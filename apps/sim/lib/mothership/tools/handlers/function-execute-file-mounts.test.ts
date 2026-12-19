import { workspaceFiles } from '@sim/db/schema'
import { dbChainMockFns, queueTableRows, resetDbChainMock } from '@sim/testing'
import { createSessionPrincipal } from '@sim/testing/factories/principal.factory'
import { encryptionMock, encryptionMockFns } from '@sim/testing/mocks/encryption.mock'
import { storageServiceMock, storageServiceMockFns } from '@sim/testing/mocks/storage-service.mock'
import { toolsMock, toolsMockFns } from '@sim/testing/mocks/tools.mock'
import { workspaceAuthzMock, workspaceAuthzMockFns } from '@sim/testing/mocks/workspace-authz.mock'
import {
  workspaceFileManagerMock,
  workspaceFileManagerMockFns,
} from '@sim/testing/mocks/workspace-file-manager.mock'
import {
  workspaceFilesListMock,
  workspaceFilesListMockFns,
} from '@sim/testing/mocks/workspace-files-list.mock'
import { workspaceUploadsMock } from '@sim/testing/mocks/workspace-uploads.mock'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const hoisted = vi.hoisted(() => ({
  render: vi.fn(),
  attachment: vi.fn(),
}))
vi.mock('@/lib/mothership/chat/application/read-attachment', () => ({
  readChatAttachment: { execute: hoisted.attachment },
}))
vi.mock('@sim/platform-authz/workspace', () => workspaceAuthzMock)
vi.mock('@/lib/uploads/contexts/workspace/file-manager', () => workspaceFileManagerMock)
vi.mock('@/lib/uploads/contexts/workspace', () => workspaceUploadsMock)
vi.mock('@/lib/workspace-files/application/list-workspace-files', () => workspaceFilesListMock)
vi.mock('@/lib/workspace-files/application/fetch-servable-workspace-file-buffer', () => ({
  fetchAuthorizedServableWorkspaceFileBuffer: hoisted.render,
}))
vi.mock('@/lib/uploads/core/storage-service', () => storageServiceMock)
vi.mock('@/lib/core/security/encryption', () => encryptionMock)
vi.mock('@/tools', () => toolsMock)

import { observeContentDelivery } from '@/lib/core/application'
import { PayloadSizeLimitError } from '@/lib/core/utils/stream-limits'
import type { SandboxFile } from '@/lib/execution/remote-sandbox/types'
import { COPILOT_APPLICATION_SYSTEM_ERROR_MESSAGE } from '@/lib/mothership/application/errors'
import { createRegistryContentGate } from '@/lib/mothership/content-delivery'
import { inspectToolResultForCopilot } from '@/lib/mothership/request/tools/resolved-secret-result'
import {
  clearHandlers,
  executeTool,
  registerHandler,
} from '@/lib/mothership/tool-executor/executor'
import type { ToolExecutionContext } from '@/lib/mothership/tool-executor/types'
import {
  executeFunctionExecute,
  resolveInputFiles,
} from '@/lib/mothership/tools/handlers/function-execute'
import { createWorkspaceFileSecretProvenanceFromRegistry } from '@/lib/uploads/contexts/workspace/file-secret-provenance'
import { readWorkspaceFileMount } from '@/lib/workspace-files/application/read-workspace-file-mount'
import { ResolvedSecretTraceRegistry } from '@/executor/utils/resolved-secret-trace-registry'

const mocks = {
  ...hoisted,
  find: workspaceFilesListMockFns.mockFindActiveWorkspaceFilesByReference,
  file: workspaceFileManagerMockFns.mockGetWorkspaceFile,
  context: workspaceFileManagerMockFns.mockLoadActiveWorkspaceFileContext,
  buffer: workspaceFileManagerMockFns.mockFetchWorkspaceFileBuffer,
  permission: workspaceAuthzMockFns.mockResolveEffectiveWorkspacePermission,
  cloud: storageServiceMockFns.mockHasCloudStorage,
  presign: storageServiceMockFns.mockGeneratePresignedDownloadUrl,
  decrypt: encryptionMockFns.mockDecryptSecret,
}

/** Reinstalls the file-manager helpers this suite fixes, after `vi.resetAllMocks()` restores defaults. */
function pinFileManagerHelpers() {
  workspaceFileManagerMockFns.mockGetSandboxWorkspaceFilePath.mockReturnValue(
    '/home/user/files/source.txt'
  )
  workspaceFileManagerMockFns.mockParseChatUploadReference.mockReturnValue(null)
}

const revision = new Date('2026-09-06T00:00:00Z')
const content = 'FILE_MOUNT_TEST_SECRET'
const file = {
  id: 'file',
  workspaceId: 'workspace',
  name: 'source.txt',
  key: 'workspace/workspace/old-key',
  size: content.length,
  type: 'text/plain',
  storageContext: 'workspace',
  contentUpdatedAt: revision,
}
const context: ToolExecutionContext = {
  userId: 'reader',
  workspaceId: 'workspace',
  chatId: 'chat',
  toolCallId: 'mount',
  copilotToolExecution: true,
}

function queueProvenance(status: 'exact' | 'unknown', currentRevision = revision, secret = false) {
  queueTableRows(workspaceFiles, [
    {
      fileContentUpdatedAt: currentRevision,
      provenanceContentUpdatedAt: currentRevision,
      secretProvenanceVersion: 1,
      status,
      entries: secret
        ? [{ name: 'MOUNT_SECRET', encryptedValue: 'fixture-ciphertext', sourceUserId: 'reader' }]
        : [],
    },
  ])
}

/** Resolves inputs under the gate `run_code` installs over the run's own registry. */
function resolveGated(
  registry: ResolvedSecretTraceRegistry,
  ...args: Parameters<typeof resolveInputFiles>
) {
  const [mountContext] = args
  return observeContentDelivery(
    createRegistryContentGate({
      registry,
      workspaceId: mountContext.workspaceId,
      organizationId: mountContext.chatOrganizationId ?? mountContext.organizationId,
      actorUserId: mountContext.userId,
    }),
    () => resolveInputFiles(...args)
  )
}

function resolve(
  trace = new ResolvedSecretTraceRegistry([], { userId: 'reader', workspaceId: 'workspace' }),
  overrides: Partial<ToolExecutionContext> = {}
) {
  return resolveGated(trace, { ...context, ...overrides }, [
    { path: 'file', sandboxPath: '/tmp/source.txt' },
  ])
}

async function run(...args: Parameters<typeof resolve>) {
  const { files, excluded } = await resolve(...args)
  expect(excluded).toEqual([])
  return files
}

/** A file the gate refuses is left out on its own, before any byte or URL is acquired. */
async function expectExcluded(...args: Parameters<typeof resolve>) {
  const { files, excluded } = await resolve(...args)
  expect(files).toEqual([])
  expect(excluded).toEqual([{ path: '/tmp/source.txt', reason: expect.any(String) }])
  expect(mocks.buffer).not.toHaveBeenCalled()
  expect(mocks.presign).not.toHaveBeenCalled()
  expect(mocks.render).not.toHaveBeenCalled()
}

function mountedBytes(mounts: SandboxFile[]) {
  expect(mounts).toHaveLength(1)
  const mount = mounts[0]
  if (!mount || mount.type === 'url') throw new Error('Expected inline mount bytes')
  expect(mount.path).toBe('/tmp/source.txt')
  return Buffer.from(mount.content, mount.encoding ?? 'utf8')
}

describe('Mothership file mounts bind content and classification to the same record', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    pinFileManagerHelpers()
    resetDbChainMock()
    mocks.file.mockResolvedValue(file)
    mocks.find.mockResolvedValue({ files: new Map([['file', file]]) })
    mocks.context.mockResolvedValue({
      workspaceId: 'workspace',
      fileId: 'file',
      workspaceOrganizationId: null,
      allowPersonalApiKeys: true,
      billedAccountUserId: 'owner',
    })
    mocks.permission.mockResolvedValue('read')
    mocks.cloud.mockReturnValue(false)
    mocks.buffer.mockResolvedValue(Buffer.from(content))
    mocks.decrypt.mockResolvedValue({ decrypted: content })
    mocks.presign.mockResolvedValue('https://storage.test/old-key')
  })

  it('never reloads a different content version after choosing the mount source', async () => {
    const replacement = {
      ...file,
      key: 'workspace/workspace/new-key',
      contentUpdatedAt: new Date(revision.getTime() + 1),
    }
    mocks.file.mockResolvedValueOnce(file).mockResolvedValue(replacement)
    mocks.buffer.mockImplementation(async (record: typeof file) =>
      Buffer.from(record.key === file.key ? 'original safe content' : content)
    )
    queueProvenance('exact')
    const mounts = await run()
    expect(mountedBytes(mounts).toString()).toBe('original safe content')
    expect(mocks.file).toHaveBeenCalledTimes(1)
    expect(mocks.buffer).toHaveBeenCalledWith(
      file,
      expect.objectContaining({ maxBytes: 10 * 1024 * 1024 })
    )
  })

  it('does not certify old bytes using a newer exact-empty sidecar at the same key', async () => {
    queueProvenance('exact', new Date(revision.getTime() + 1))
    const trace = new ResolvedSecretTraceRegistry([], {
      userId: 'reader',
      workspaceId: 'workspace',
    })
    await expectExcluded(trace)
    /** Leaving the file out keeps the run's registry, and every later run in the chat, intact. */
    expect(trace.isComplete()).toBe(true)
  })

  it.each(['safe', 'secret', 'unknown'] as const)(
    'preserves %s classification for stable buffered bytes',
    async (kind) => {
      queueProvenance(kind === 'unknown' ? 'unknown' : 'exact', revision, kind === 'secret')
      const trace = new ResolvedSecretTraceRegistry([], {
        userId: 'reader',
        workspaceId: 'workspace',
      })
      if (kind === 'unknown') {
        await expectExcluded(trace)
        return
      }
      expect(mountedBytes(await run(trace)).toString()).toBe(content)
      const observation = inspectToolResultForCopilot(
        { success: true, output: content },
        trace,
        'run_code'
      )
      expect(JSON.stringify(observation.result).includes(content)).toBe(kind === 'safe')
    }
  )

  /**
   * The run's code can read every mounted byte, so the per-call registry the Copilot projection
   * and output-file writers read must carry the mount's own verdict across the crossing: exact
   * mounts keep redacting and clean mounts stay readable, while an unknown file never enters the
   * runtime and the requested code never runs with incomplete inputs.
   */
  it.each(['safe', 'secret', 'unknown'] as const)(
    'carries a %s mount verdict across the run_code crossing',
    async (kind) => {
      queueProvenance(kind === 'unknown' ? 'unknown' : 'exact', revision, kind === 'secret')
      toolsMockFns.mockExecuteTool.mockResolvedValue({
        success: true,
        output: { result: content, stdout: content },
      })
      const trace = new ResolvedSecretTraceRegistry([], {
        userId: 'reader',
        workspaceId: 'workspace',
      })
      const result = await executeFunctionExecute(
        {
          code: "print(open('/tmp/source.txt').read())",
          language: 'python',
          inputs: { files: [{ path: 'file', sandboxPath: '/tmp/source.txt' }] },
        },
        { ...context, resolvedSecretTraceRegistry: trace }
      )

      if (kind === 'unknown') {
        expect(toolsMockFns.mockExecuteTool).not.toHaveBeenCalled()
        expect(result.success).toBe(false)
        expect(mocks.buffer).not.toHaveBeenCalled()
        expect(result.output).toMatchObject({
          codeExecuted: false,
          excludedInputs: [{ path: '/tmp/source.txt', reason: expect.any(String) }],
        })
        return
      }
      const observation = inspectToolResultForCopilot(result, trace, 'run_code')
      const written = await createWorkspaceFileSecretProvenanceFromRegistry(trace, result.output, {
        userId: 'reader',
        workspaceId: 'workspace',
      })
      expect(JSON.stringify(observation.result).includes(content)).toBe(kind === 'safe')
      expect(observation.safe).toBe(true)
      expect(written).toMatchObject({
        safe: true,
        provenance: {
          status: 'exact',
          // A mounted file's secret crosses anonymously: its ciphertext binds it, not a name.
          entries:
            kind === 'secret'
              ? [
                  {
                    encryptedValue: 'fixture-ciphertext',
                    sourceUserId: 'reader',
                    sourceWorkspaceId: 'workspace',
                  },
                ]
              : [],
        },
      })
    }
  )

  it('denies revoked access before content or signed URL acquisition', async () => {
    mocks.permission.mockResolvedValue(null)
    await expect(resolve()).rejects.toThrow('permissions')
    expect(mocks.file).not.toHaveBeenCalled()
    expect(mocks.buffer).not.toHaveBeenCalled()
    expect(mocks.presign).not.toHaveBeenCalled()
  })

  it('preserves arbitrary bytes even when the stored MIME claims text', async () => {
    const bytes = Buffer.from([0, 255, 13, 10, 128, 195, 0])
    mocks.buffer.mockResolvedValue(bytes)
    queueProvenance('exact')
    expect(mountedBytes(await run())).toEqual(bytes)
  })

  it('uses the same canonical key for a cloud mount without buffering its content', async () => {
    mocks.cloud.mockReturnValue(true)
    queueProvenance('exact')
    expect(await run()).toEqual([
      {
        type: 'url',
        path: '/tmp/source.txt',
        url: 'https://storage.test/old-key',
        maxBytes: file.size,
      },
    ])
    expect(mocks.presign).toHaveBeenCalledWith(file.key, 'workspace', 1800)
    expect(mocks.buffer).not.toHaveBeenCalled()
  })

  it('leaves out a file whose revision is missing, without touching the run registry', async () => {
    mocks.file.mockResolvedValue({ ...file, contentUpdatedAt: null })
    const trace = new ResolvedSecretTraceRegistry([], {
      userId: 'reader',
      workspaceId: 'workspace',
    })
    await expectExcluded(trace)
    expect(trace.isComplete()).toBe(true)
  })

  /** An outage is not a verdict: the run fails, retryable, before any byte is read. */
  it('fails the mount on a classification outage before reading bytes', async () => {
    dbChainMockFns.limit.mockRejectedValueOnce(new Error('Classification unavailable'))
    await expect(resolve()).rejects.toThrow('Classification unavailable')
    expect(mocks.buffer).not.toHaveBeenCalled()
    expect(mocks.presign).not.toHaveBeenCalled()
  })

  it('does not use a newer sidecar to certify a signed mount either', async () => {
    mocks.cloud.mockReturnValue(true)
    queueProvenance('exact', new Date(revision.getTime() + 1))
    await expectExcluded()
  })

  it('renders generated documents with the acting principal and retains the rendered bytes', async () => {
    const document = { ...file, name: 'report.docx', type: 'text/x-docxjs' }
    const bytes = Buffer.from([80, 75, 255, 128, 0])
    mocks.file.mockResolvedValue(document)
    mocks.cloud.mockReturnValue(true)
    mocks.render.mockResolvedValue({ buffer: bytes, contentType: 'application/octet-stream' })
    queueProvenance('exact')
    expect(mountedBytes(await run())).toEqual(bytes)
    expect(mocks.render).toHaveBeenCalledWith(
      document,
      expect.objectContaining({ kind: 'delegated', subjectUserId: 'reader' }),
      expect.objectContaining({ maxBytes: 10 * 1024 * 1024 })
    )
    expect(mocks.buffer).not.toHaveBeenCalled()
    expect(mocks.presign).not.toHaveBeenCalled()
  })

  it('stops before acquiring a mount when the tool was already aborted', async () => {
    const controller = new AbortController()
    controller.abort(new Error('Stopped'))
    await expect(resolve(undefined, { abortSignal: controller.signal })).rejects.toThrow('Stopped')
    expect(mocks.context).not.toHaveBeenCalled()
    expect(mocks.buffer).not.toHaveBeenCalled()
    expect(mocks.presign).not.toHaveBeenCalled()
  })

  it('does not hand completed bytes to the runtime after Stop during their read', async () => {
    const controller = new AbortController()
    queueProvenance('exact')
    mocks.buffer.mockImplementation(async () => {
      controller.abort(new Error('Stopped during read'))
      return Buffer.from(content)
    })
    await expect(resolve(undefined, { abortSignal: controller.signal })).rejects.toThrow(
      'Stopped during read'
    )
    expect(mocks.buffer).toHaveBeenCalledTimes(1)
  })

  it('does not charge the supplied mount budget when byte acquisition fails', async () => {
    const budget = { buffered: 40 * 1024 * 1024, url: 500 }
    mocks.buffer.mockRejectedValue(new Error('Storage unavailable'))
    await expect(
      readWorkspaceFileMount.execute({
        principal: createSessionPrincipal({ userId: 'reader', sessionId: 'fixture' }),
        input: {
          fileId: 'file',
          assertedWorkspaceId: 'workspace',
          mountPath: '/tmp/source.txt',
          budget,
        },
      })
    ).rejects.toThrow('Storage unavailable')
    expect(budget).toEqual({ buffered: 40 * 1024 * 1024, url: 500 })
    expect(dbChainMockFns.select).not.toHaveBeenCalled()
  })
})

describe('organization-owned upload mounts', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    pinFileManagerHelpers()
    mocks.attachment.mockResolvedValue({
      id: 'upload',
      name: 'data.txt',
      buffer: Buffer.from('public input'),
    })
  })
  it('mounts the exact authorized private chat upload with no workspace lookup', async () => {
    const registry = new ResolvedSecretTraceRegistry([], { userId: 'reader' })
    const result = await resolveGated(
      registry,
      {
        ...context,
        workspaceId: undefined,
        organizationId: 'org',
        resolvedSecretTraceRegistry: registry,
      },
      [{ path: 'uploads/upload', sandboxPath: '/tmp/input.txt' }],
      [],
      []
    )
    expect(result.excluded).toEqual([])
    expect(result.files).toEqual([
      {
        path: '/tmp/input.txt',
        content: Buffer.from('public input').toString('base64'),
        encoding: 'base64',
      },
    ])
    expect(mocks.attachment).toHaveBeenCalledWith({
      principal: expect.objectContaining({
        kind: 'organization_delegated',
        organizationId: 'org',
        subjectUserId: 'reader',
        resourceScope: { chatId: 'chat' },
      }),
      input: expect.objectContaining({ chatId: 'chat', reference: 'uploads/upload' }),
    })
    expect(mocks.find).not.toHaveBeenCalled()
    expect(registry.isComplete()).toBe(true)
  })
  it.each(['missing', 'absence', 'matching-secret'] as const)(
    'accepts intentionally uploaded bytes with $0 source provenance without activating them',
    async (source) => {
      const parent = new ResolvedSecretTraceRegistry([], { userId: 'reader' })
      if (source === 'absence') parent.markIncomplete('source-provenance-incomplete')
      if (source === 'matching-secret') {
        mocks.decrypt.mockResolvedValue({ decrypted: 'public input' })
        await parent.importProvenance(
          {
            version: 1,
            complete: true,
            scope: { userId: 'reader' },
            entries: [{ name: 'TOKEN', encryptedValue: 'encrypted:public input' }],
          },
          { trusted: true }
        )
      }
      const registry = new ResolvedSecretTraceRegistry([], { userId: 'reader' })
      const result = await resolveGated(
        registry,
        {
          ...context,
          workspaceId: undefined,
          organizationId: 'org',
          ...(source === 'missing' ? {} : { resolvedSecretTraceRegistry: parent }),
        },
        [{ path: 'uploads/upload', sandboxPath: '/tmp/input.txt' }],
        [],
        []
      )
      expect(result.files).toEqual([
        {
          path: '/tmp/input.txt',
          content: Buffer.from('public input').toString('base64'),
          encoding: 'base64',
        },
      ])
      expect(registry.exportCheckpointProvenance()).toMatchObject({ complete: true, entries: [] })
    }
  )
  it('does not repair an existing protection fault when an intentional upload is mounted', async () => {
    const registry = new ResolvedSecretTraceRegistry([], { userId: 'reader' })
    registry.markIncomplete('entry-decrypt-failed')
    const result = await resolveGated(
      registry,
      {
        ...context,
        workspaceId: undefined,
        organizationId: 'org',
        resolvedSecretTraceRegistry: registry,
      },
      [{ path: 'uploads/upload' }],
      [],
      []
    )
    expect(result.files).toHaveLength(1)
    expect(registry.isPermanentlyIncomplete()).toBe(true)
  })
  it('requires a target for workspace files and never treats missing upload authority as a workspace fallback', async () => {
    const registry = new ResolvedSecretTraceRegistry([], { userId: 'reader' })
    await expect(
      resolveGated(
        registry,
        { ...context, workspaceId: undefined, organizationId: 'org' },
        [{ path: 'files/secret.txt' }],
        [],
        []
      )
    ).rejects.toThrow('explicit workspace')
    mocks.attachment.mockRejectedValue(new Error('Attachment not found'))
    await expect(
      resolveGated(
        registry,
        { ...context, workspaceId: undefined, organizationId: 'org' },
        [{ path: 'uploads/foreign' }],
        [],
        []
      )
    ).rejects.toThrow('Attachment not found')
    expect(mocks.find).not.toHaveBeenCalled()
  })
})

describe('run_function tells the model which file mount is over a size limit', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    pinFileManagerHelpers()
    resetDbChainMock()
    mocks.context.mockResolvedValue({
      workspaceId: 'workspace',
      fileId: 'file',
      workspaceOrganizationId: null,
      allowPersonalApiKeys: true,
      billedAccountUserId: 'owner',
    })
    mocks.permission.mockResolvedValue('read')
    clearHandlers()
    registerHandler('run_function', executeFunctionExecute)
  })

  it.each([
    { name: 'inline file', cloud: false, size: 11 * 1024 * 1024, type: 'text/plain' },
    { name: 'signed-URL file', cloud: true, size: 3 * 1024 * 1024 * 1024, type: 'text/plain' },
    { name: 'rendered document', cloud: true, size: 1, type: 'text/x-docxjs' },
  ])('names the $name instead of asking for a retry', async ({ cloud, size, type }) => {
    const oversized = { ...file, size, type }
    mocks.file.mockResolvedValue(oversized)
    mocks.find.mockResolvedValue({ files: new Map([['file', oversized]]) })
    mocks.cloud.mockReturnValue(cloud)
    mocks.render.mockRejectedValue(
      new PayloadSizeLimitError({ label: 'Rendered document', maxBytes: 1 })
    )
    queueProvenance('exact')

    const result = await executeTool(
      'run_function',
      {
        code: 'print(1)',
        language: 'python',
        inputs: { files: [{ path: 'file', sandboxPath: '/tmp/source.txt' }] },
      },
      { ...context, userPermission: 'write' }
    )

    expect(result.success).toBe(false)
    expect(result.error).toContain('"/tmp/source.txt"')
    expect(result.error).toContain('mount limit')
    expect(result.error).not.toBe(COPILOT_APPLICATION_SYSTEM_ERROR_MESSAGE)
    expect(toolsMockFns.mockExecuteTool).not.toHaveBeenCalled()
  })
})
