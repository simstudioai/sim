import { readWorkspaceFileContentMock } from '@sim/testing/mocks/read-workspace-file-content.mock'
import { readWorkspaceFileMetadataMock } from '@sim/testing/mocks/read-workspace-file-metadata.mock'
import { redisConfigMockFns } from '@sim/testing/mocks/redis-config.mock'
import { createMockRedis } from '@sim/testing/mocks/redis.mock'
import { generateId } from '@sim/utils/id'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ServerToolContext } from '@/lib/mothership/tools/server/base-tool'
import type { WorkspaceFileRecord } from '@/lib/uploads/contexts/workspace/file-manager'

const { executeFileUseCase, compileDoc, runSandboxTask } = vi.hoisted(() => ({
  executeFileUseCase: vi.fn(),
  compileDoc: vi.fn(),
  runSandboxTask: vi.fn(),
}))

vi.mock('@/lib/mothership/application/execute-file-use-case', () => ({
  executeCopilotFileUseCase: executeFileUseCase,
  resolveCopilotWorkspaceFileReference: vi.fn(async () => undefined),
}))
vi.mock('@/lib/mothership/auth/file-delegation', async () => {
  const { messageForCopilotApplicationError } = await import('@/lib/mothership/application/errors')
  return {
    resolveCopilotFilePrincipal: () => ({ kind: 'session', userId: 'user-1' }),
    messageForCopilotFileError: messageForCopilotApplicationError,
  }
})
vi.mock('@/lib/execution/sandbox/run-task', () => ({ runSandboxTask }))
vi.mock('@/lib/uploads/documents/compile', () => ({
  compileDoc,
  getE2BDocFormat: async () => null,
  DOCXJS_SOURCE_MIME: 'text/x-docxjs',
  PPTXGENJS_SOURCE_MIME: 'text/x-pptxgenjs',
}))
vi.mock('@/lib/mothership/tools/server/files/embedded-image-refs', () => ({
  buildEmbeddedImageRefWarning: async () => '',
}))
vi.mock('@/lib/mothership/tools/server/files/folder-application', () => ({
  ensureCopilotFileFolderPath: async () => null,
}))
vi.mock('@/lib/workspace-files/application/create-workspace-file', () => ({
  admitCreateWorkspaceFile: async () => {},
  createWorkspaceFile: { execute: vi.fn() },
}))
vi.mock('@/lib/workspace-files/application/delete-workspace-file', () => ({
  deleteWorkspaceFileOperation: { execute: vi.fn() },
}))
vi.mock(
  '@/lib/workspace-files/application/read-workspace-file-content',
  () => readWorkspaceFileContentMock
)
vi.mock(
  '@/lib/workspace-files/application/read-workspace-file-metadata',
  () => readWorkspaceFileMetadataMock
)
vi.mock('@/lib/workspace-files/application/rename-workspace-file', () => ({
  renameWorkspaceFile: { execute: vi.fn() },
}))
vi.mock('@/lib/workspace-files/application/update-workspace-file-content', () => ({
  updateWorkspaceFileContent: { execute: vi.fn() },
}))

import { extractResourcesFromToolResult } from '@/lib/mothership/resources/extraction'
import { editContentServerTool } from '@/lib/mothership/tools/server/files/edit-content'
import { consumeLatestFileIntent } from '@/lib/mothership/tools/server/files/intent-store'
import { workspaceFileServerTool } from '@/lib/mothership/tools/server/files/workspace-file'
import { createWorkspaceFile } from '@/lib/workspace-files/application/create-workspace-file'
import { updateWorkspaceFileContent } from '@/lib/workspace-files/application/update-workspace-file-content'

function file(name: string, workspaceId: string): WorkspaceFileRecord {
  return {
    id: generateId(),
    workspaceId,
    name,
    key: name,
    path: name,
    size: 0,
    type: 'text/markdown',
    uploadedBy: 'user-1',
    uploadedAt: new Date(),
    updatedAt: new Date(),
  }
}

function context(workspaceId = generateId()): ServerToolContext {
  return {
    userId: 'user-1',
    workspaceId,
    chatId: 'chat',
    messageId: 'message',
    toolCallId: 'prepare',
  }
}

/**
 * The prepare and apply tools hand the intent over through Redis hashes, so the client keeps the
 * hashes it is given; everything else stays the shared mock's default.
 */
function createHashBackedRedis() {
  const hashes = new Map<string, Map<string, string>>()
  const redis = createMockRedis()
  redis.hset.mockImplementation(async (key: string, field: string, value: string) => {
    const hash = hashes.get(key) ?? new Map<string, string>()
    hashes.set(key, hash)
    hash.set(field, value)
    return 1
  })
  redis.hget.mockImplementation(
    async (key: string, field: string) => hashes.get(key)?.get(field) ?? null
  )
  redis.hgetall.mockImplementation(async (key: string) =>
    Object.fromEntries(hashes.get(key) ?? new Map<string, string>())
  )
  redis.hdel.mockImplementation(async (key: string, ...fields: string[]) => {
    const hash = hashes.get(key)
    return fields.filter((field) => hash?.delete(field)).length
  })
  return redis
}

beforeEach(() => {
  redisConfigMockFns.mockGetRedisClient.mockReturnValue(createHashBackedRedis())
})

describe('prepared file write across tool invocations', () => {
  it('creates then applies content in a new tool context without another prepare', async () => {
    const prepareContext = context()
    const created = file('actions.md', prepareContext.workspaceId!)
    executeFileUseCase.mockResolvedValue({ file: created })
    const prepared = await workspaceFileServerTool.execute(
      {
        operation: 'create',
        target: { kind: 'new_file', fileName: created.name },
        title: 'Actions',
      },
      prepareContext
    )
    expect(prepared.success).toBe(true)
    const content = '- [ ] Check the result — Dana\n'
    const applyContext = { ...prepareContext, toolCallId: 'apply' }
    const applied = await editContentServerTool.execute({ content }, applyContext)
    expect(applied.success, applied.message).toBe(true)
    expect(extractResourcesFromToolResult('apply_file_edit', applied)).toEqual([
      { type: 'file', id: created.id, title: created.name },
    ])
    expect(executeFileUseCase).toHaveBeenNthCalledWith(
      1,
      prepareContext,
      createWorkspaceFile,
      expect.objectContaining({ content: '', name: created.name })
    )
    expect(executeFileUseCase).toHaveBeenNthCalledWith(
      2,
      applyContext,
      updateWorkspaceFileContent,
      expect.objectContaining({ fileId: created.id, content }),
      { fileId: created.id }
    )
    expect(
      await consumeLatestFileIntent(prepareContext.workspaceId!, prepareContext)
    ).toBeUndefined()
  })

  it('tells the agent why an .html file it wrote is not a page', async () => {
    const write = async (content: string) => {
      const workspaceId = generateId()
      const prepareContext = context(workspaceId)
      executeFileUseCase.mockResolvedValue({ file: file('page.html', workspaceId) })
      await workspaceFileServerTool.execute(
        {
          operation: 'create',
          target: { kind: 'new_file', fileName: 'page.html' },
          title: 'Page',
        },
        prepareContext
      )
      return editContentServerTool.execute({ content }, { ...prepareContext, toolCallId: 'apply' })
    }

    const invalid = await write('---\nlayout: docs\n---\n# Body\n')
    expect(invalid.success, invalid.message).toBe(true)
    expect(invalid.message).toContain('not a valid Sim page: header field "title"')
    const valid = await write('---\ntitle: T\n---\n# Body\n')
    expect(valid.success, valid.message).toBe(true)
    expect(valid.message).not.toContain('WARNING')
  })

  it('prepares empty document targets without trying to compile absent source', async () => {
    const prepareContext = context()
    const created = file('report.pdf', prepareContext.workspaceId!)
    executeFileUseCase.mockResolvedValue({ file: created })
    const prepared = await workspaceFileServerTool.execute(
      {
        operation: 'create',
        target: { kind: 'new_file', fileName: created.name },
        title: 'Report',
      },
      prepareContext
    )
    expect(prepared.success, prepared.message).toBe(true)
    expect(runSandboxTask).not.toHaveBeenCalled()
    expect(compileDoc).not.toHaveBeenCalled()
    expect(
      (await consumeLatestFileIntent(prepareContext.workspaceId!, prepareContext))?.fileId
    ).toBe(created.id)
  })

  it.each([
    { operation: 'append' },
    {
      operation: 'patch',
      edit: { strategy: 'search_replace', search: 'total', replace: 'sum' },
    },
  ] as const)('refuses to $operation a file that is not UTF-8', async (change) => {
    const workspaceId = generateId()
    const prepareContext = context(workspaceId)
    const stored = file('export.csv', workspaceId)
    executeFileUseCase.mockResolvedValue({
      file: stored,
      content: Buffer.from('caf\u00e9,total\n', 'latin1'),
    })

    const prepared = await workspaceFileServerTool.execute(
      { ...change, target: { kind: 'file_id', fileId: stored.id }, title: 'Edit' },
      prepareContext
    )

    expect(prepared.success).toBe(false)
    expect(prepared.message).toContain('not UTF-8')
    expect(await consumeLatestFileIntent(workspaceId, prepareContext)).toBeUndefined()
  })

  it('keeps the byte order mark of a file it appends to', async () => {
    const workspaceId = generateId()
    const prepareContext = context(workspaceId)
    const stored = file('export.csv', workspaceId)
    executeFileUseCase.mockResolvedValue({
      file: stored,
      content: Buffer.from('\uFEFFcaf\u00e9,1'),
    })
    const prepared = await workspaceFileServerTool.execute(
      {
        operation: 'append',
        target: { kind: 'file_id', fileId: stored.id },
        title: 'Edit',
      },
      prepareContext
    )
    expect(prepared.success, prepared.message).toBe(true)

    await editContentServerTool.execute(
      { content: 'th\u00e9,2' },
      { ...prepareContext, toolCallId: 'apply' }
    )

    expect(executeFileUseCase).toHaveBeenLastCalledWith(
      expect.anything(),
      updateWorkspaceFileContent,
      expect.objectContaining({ content: '\uFEFFcaf\u00e9,1\nth\u00e9,2' }),
      { fileId: stored.id }
    )
  })

  it('keeps parallel subagent file preparations on their own channels', async () => {
    const common = context()
    const first = { ...common, parentToolCallId: 'child-a' }
    const second = { ...common, parentToolCallId: 'child-b' }
    const files = [file('a.md', common.workspaceId!), file('b.md', common.workspaceId!)]
    executeFileUseCase
      .mockResolvedValueOnce({ file: files[0] })
      .mockResolvedValueOnce({ file: files[1] })
    await Promise.all(
      [first, second].map((ctx, index) =>
        workspaceFileServerTool.execute(
          {
            operation: 'create',
            target: { kind: 'new_file', fileName: files[index]!.name },
            title: 'Write',
          },
          ctx
        )
      )
    )
    await editContentServerTool.execute({ content: 'A' }, { ...first, toolCallId: 'apply-a' })
    await editContentServerTool.execute({ content: 'B' }, { ...second, toolCallId: 'apply-b' })
    expect(executeFileUseCase).toHaveBeenNthCalledWith(
      3,
      expect.objectContaining({ parentToolCallId: 'child-a' }),
      updateWorkspaceFileContent,
      expect.objectContaining({ fileId: files[0]!.id, content: 'A' }),
      { fileId: files[0]!.id }
    )
    expect(executeFileUseCase).toHaveBeenNthCalledWith(
      4,
      expect.objectContaining({ parentToolCallId: 'child-b' }),
      updateWorkspaceFileContent,
      expect.objectContaining({ fileId: files[1]!.id, content: 'B' }),
      { fileId: files[1]!.id }
    )
  })
})
