import { createSessionPrincipal } from '@sim/testing/factories/principal.factory'
import { auditMock, auditMockFns } from '@sim/testing/mocks/audit.mock'
import {
  mothershipAsyncRunsMock,
  mothershipAsyncRunsMockFns,
} from '@sim/testing/mocks/mothership-async-runs.mock'
import {
  mothershipWorkspaceTargetMock,
  mothershipWorkspaceTargetMockFns,
} from '@sim/testing/mocks/mothership-workspace-target.mock'
import { workspaceAuthzMock, workspaceAuthzMockFns } from '@sim/testing/mocks/workspace-authz.mock'
import {
  workspaceFileReferenceMock,
  workspaceFileReferenceMockFns,
} from '@sim/testing/mocks/workspace-file-reference.mock'
import {
  workspaceUploadsMock,
  workspaceUploadsMockFns,
} from '@sim/testing/mocks/workspace-uploads.mock'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { createFile, readAttachment } = vi.hoisted(() => ({
  createFile: vi.fn(),
  readAttachment: vi.fn(),
}))

vi.mock('@sim/platform-authz/workspace', () => workspaceAuthzMock)
vi.mock('@sim/audit', () => auditMock)
vi.mock('@/lib/mothership/async-runs/repository', () => mothershipAsyncRunsMock)
vi.mock('@/lib/mothership/application/workspace-target', () => mothershipWorkspaceTargetMock)
vi.mock(
  '@/lib/workspace-files/application/resolve-workspace-file-reference',
  () => workspaceFileReferenceMock
)
vi.mock('@/lib/uploads/contexts/workspace', () => workspaceUploadsMock)
vi.mock('@/lib/mothership/chat/application/read-attachment', () => ({
  readChatAttachment: { execute: readAttachment },
}))
vi.mock('@/lib/workspace-files/application/create-workspace-file', () => ({
  createAuthorizedWorkspaceFile: createFile,
  projectCreateWorkspaceFileAudit: (result: { file: { id: string; name: string } }) => ({
    action: 'FILE_UPLOADED',
    resourceType: 'FILE',
    resourceId: result.file.id,
    resourceName: result.file.name,
  }),
}))

import {
  admitBrowserDownloadSave,
  readBrowserUploadFile,
  saveBrowserDownload,
} from '@/lib/browser-agent/application/browser-file-transfer'

const mocks = {
  getAsyncToolCall: mothershipAsyncRunsMockFns.mockGetAsyncToolCall,
  getRunSegment: mothershipAsyncRunsMockFns.mockGetRunSegment,
  claimDownload: mothershipAsyncRunsMockFns.mockClaimBrowserDownloadSave,
  resolveReference: workspaceFileReferenceMockFns.mockResolveReferencedWorkspaceFileContext,
  resolveTarget: mothershipWorkspaceTargetMockFns.mockResolveInvocationWorkspace,
  createFile,
  readAttachment,
}
const resolvePermission = workspaceAuthzMockFns.mockResolveEffectiveWorkspacePermission
const recordAudit = auditMockFns.mockRecordAudit
const fetchBuffer = workspaceUploadsMockFns.mockFetchWorkspaceFileBuffer
const loadWorkspace = workspaceUploadsMockFns.mockLoadActiveWorkspaceContext

const principal = createSessionPrincipal()
const workspace = {
  workspaceId: 'workspace-1',
  workspaceOrganizationId: null,
  allowPersonalApiKeys: true,
  billedAccountUserId: 'owner-1',
}
const file = { id: 'file-1', name: 'resume.pdf', folderPath: null, vfsNamespace: 'files' }

function claimedCall(
  toolName: string,
  args: Record<string, unknown>,
  targetWorkspaceId: string | null = null
) {
  return {
    toolCallId: 'call-1',
    runId: 'run-1',
    toolName,
    status: 'running',
    claimedBy: 'desktop-browser',
    targetWorkspaceId,
    args,
  }
}

describe('browser file transfer use cases', () => {
  beforeEach(() => {
    resolvePermission.mockResolvedValue('write')
    mocks.claimDownload.mockResolvedValue(true)
    mocks.getRunSegment.mockResolvedValue({
      id: 'run-1',
      userId: 'user-1',
      workspaceId: 'workspace-1',
      chatId: 'chat-1',
    })
    mocks.resolveReference.mockResolvedValue({ ...workspace, fileId: file.id, file })
    fetchBuffer.mockResolvedValue(Buffer.from('pdf'))
    loadWorkspace.mockResolvedValue(workspace)
    mocks.createFile.mockResolvedValue({ file: { ...file, id: 'file-2', name: 'report.csv' } })
  })

  it('reads the file the claimed call names, scoped to its run workspace and chat', async () => {
    mocks.getAsyncToolCall.mockResolvedValue(
      claimedCall('browser_upload_file', { paths: ['user-local/x', 'files/resume.pdf'] })
    )

    await expect(
      readBrowserUploadFile.execute({ principal, input: { toolCallId: 'call-1', index: 1 } })
    ).resolves.toEqual({ name: file.name, content: Buffer.from('pdf') })

    expect(mocks.resolveReference).toHaveBeenCalledWith(
      principal,
      { workspaceId: 'workspace-1', reference: 'files/resume.pdf', chatId: 'chat-1' },
      { includeChatUploads: true }
    )
  })

  it.each([
    ['another tool', claimedCall('browser_click', { paths: ['files/a'] })],
    [
      'an unclaimed call',
      { ...claimedCall('browser_upload_file', { paths: ['files/a'] }), status: 'pending' },
    ],
    [
      'a call claimed elsewhere',
      {
        ...claimedCall('browser_upload_file', { paths: ['files/a'] }),
        claimedBy: 'desktop-terminal',
      },
    ],
  ])('conceals %s', async (_label, call) => {
    mocks.getAsyncToolCall.mockResolvedValue(call)

    await expect(
      readBrowserUploadFile.execute({ principal, input: { toolCallId: 'call-1', index: 0 } })
    ).rejects.toMatchObject({ code: 'not_found' })
    expect(mocks.resolveReference).not.toHaveBeenCalled()
  })

  it('refuses another user and local-folder or missing paths', async () => {
    mocks.getAsyncToolCall.mockResolvedValue(
      claimedCall('browser_upload_file', { paths: ['user-local/Docs--m1/a.pdf'] })
    )

    await expect(
      readBrowserUploadFile.execute({ principal, input: { toolCallId: 'call-1', index: 0 } })
    ).rejects.toMatchObject({ code: 'not_found' })
    await expect(
      readBrowserUploadFile.execute({ principal, input: { toolCallId: 'call-1', index: 3 } })
    ).rejects.toMatchObject({ code: 'not_found' })

    mocks.getRunSegment.mockResolvedValue({
      id: 'run-1',
      userId: 'someone-else',
      workspaceId: 'workspace-1',
      chatId: 'chat-1',
    })
    await expect(
      readBrowserUploadFile.execute({ principal, input: { toolCallId: 'call-1', index: 0 } })
    ).rejects.toMatchObject({ code: 'not_found' })
    expect(mocks.resolveReference).not.toHaveBeenCalled()
  })

  it('saves a download under the call name, typed by extension, and audits it', async () => {
    mocks.getAsyncToolCall.mockResolvedValue(
      claimedCall('browser_save_download', { downloadId: 'd1', name: ' report.csv ' })
    )

    const result = await saveBrowserDownload.execute({
      principal,
      input: { toolCallId: 'call-1', name: 'export-9Q2Z.csv', content: Buffer.from('a,b') },
    })

    expect(result.file.name).toBe('report.csv')
    expect(mocks.createFile).toHaveBeenCalledWith(
      expect.objectContaining({
        input: {
          workspaceId: 'workspace-1',
          name: 'report.csv',
          contentType: 'text/csv',
          exactName: false,
        },
        content: Buffer.from('a,b'),
      })
    )
    expect(recordAudit).toHaveBeenCalledOnce()
  })

  it('consumes one download save before any overlapping request can create another file', async () => {
    mocks.getAsyncToolCall.mockResolvedValue(
      claimedCall('browser_save_download', { downloadId: 'd1' })
    )
    mocks.claimDownload.mockResolvedValueOnce(true).mockResolvedValue(false)
    let finishSave!: (value: { file: typeof file }) => void
    mocks.createFile.mockReturnValueOnce(
      new Promise((resolve) => {
        finishSave = resolve
      })
    )
    const input = { toolCallId: 'call-1', name: 'report.csv', content: Buffer.from('a,b') }
    const first = saveBrowserDownload.execute({ principal, input })
    await vi.waitFor(() => expect(mocks.createFile).toHaveBeenCalledOnce())
    await expect(saveBrowserDownload.execute({ principal, input })).rejects.toMatchObject({
      code: 'conflict',
    })
    finishSave({ file })
    await first
    await expect(saveBrowserDownload.execute({ principal, input })).rejects.toMatchObject({
      code: 'conflict',
    })
    expect(mocks.createFile).toHaveBeenCalledOnce()
    expect(recordAudit).toHaveBeenCalledOnce()
  })

  it('does not repeat a save after an uncertain storage failure', async () => {
    mocks.getAsyncToolCall.mockResolvedValue(
      claimedCall('browser_save_download', { downloadId: 'd1' })
    )
    mocks.claimDownload.mockResolvedValueOnce(true).mockResolvedValue(false)
    mocks.createFile.mockRejectedValueOnce(new Error('Response lost after persistence'))
    const input = { toolCallId: 'call-1', name: 'report.csv', content: Buffer.from('a,b') }
    await expect(saveBrowserDownload.execute({ principal, input })).rejects.toThrow('Response lost')
    await expect(saveBrowserDownload.execute({ principal, input })).rejects.toMatchObject({
      code: 'conflict',
    })
    expect(mocks.createFile).toHaveBeenCalledOnce()
    expect(recordAudit).not.toHaveBeenCalled()
  })

  it('does not consume a save before workspace authorization succeeds', async () => {
    mocks.getAsyncToolCall.mockResolvedValue(
      claimedCall('browser_save_download', { downloadId: 'd1' })
    )
    resolvePermission.mockResolvedValue(null)
    await expect(
      saveBrowserDownload.execute({
        principal,
        input: { toolCallId: 'call-1', name: 'report.csv', content: Buffer.from('a,b') },
      })
    ).rejects.toThrow()
    expect(mocks.claimDownload).not.toHaveBeenCalled()
    expect(mocks.createFile).not.toHaveBeenCalled()
  })

  it('admits a download save without claiming, creating, or auditing, and refuses a foreign run', async () => {
    mocks.getAsyncToolCall.mockResolvedValue(
      claimedCall('browser_save_download', { downloadId: 'd1' })
    )
    await expect(
      admitBrowserDownloadSave(principal, { toolCallId: 'call-1', name: 'report.csv' })
    ).resolves.toBeUndefined()

    mocks.getRunSegment.mockResolvedValue({
      id: 'run-1',
      userId: 'someone-else',
      workspaceId: 'workspace-1',
      chatId: 'chat-1',
    })
    await expect(
      admitBrowserDownloadSave(principal, { toolCallId: 'call-1', name: 'report.csv' })
    ).rejects.toMatchObject({ code: 'not_found' })
    expect(mocks.claimDownload).not.toHaveBeenCalled()
    expect(mocks.createFile).not.toHaveBeenCalled()
    expect(recordAudit).not.toHaveBeenCalled()
  })

  it('falls back to the downloaded file name and never saves for an upload call', async () => {
    mocks.getAsyncToolCall.mockResolvedValueOnce(
      claimedCall('browser_save_download', { downloadId: 'd1' })
    )
    await saveBrowserDownload.execute({
      principal,
      input: { toolCallId: 'call-1', name: 'invoice.pdf', content: Buffer.from('%PDF') },
    })
    expect(mocks.createFile).toHaveBeenLastCalledWith(
      expect.objectContaining({ input: expect.objectContaining({ name: 'invoice.pdf' }) })
    )

    mocks.getAsyncToolCall.mockResolvedValueOnce(
      claimedCall('browser_upload_file', { paths: ['files/a'] })
    )
    await expect(
      saveBrowserDownload.execute({
        principal,
        input: { toolCallId: 'call-1', name: 'x.pdf', content: Buffer.from('x') },
      })
    ).rejects.toMatchObject({ code: 'not_found' })
    expect(mocks.createFile).toHaveBeenCalledTimes(1)
  })

  describe('which workspace a transfer reaches', () => {
    const organizationRun = {
      id: 'run-1',
      userId: 'user-1',
      workspaceId: null,
      organizationId: 'org-1',
      chatId: 'chat-1',
    }
    /** Stored files by workspace and reference; a lookup anywhere else finds nothing. */
    const stored: Record<string, Record<string, { id: string; name: string }>> = {
      'workspace-1': {
        'files/resume.pdf': { id: 'ws1-resume', name: 'resume.pdf' },
        'uploads/shot.png': { id: 'ws1-chat-shot', name: 'shot.png' },
      },
      'workspace-2': { 'files/resume.pdf': { id: 'ws2-resume', name: 'resume.pdf' } },
    }
    /** Workspaces the organization chat may target. */
    const chatTargets = new Set(['workspace-2'])

    function read(index = 0) {
      return readBrowserUploadFile.execute({ principal, input: { toolCallId: 'call-1', index } })
    }
    function save() {
      return saveBrowserDownload.execute({
        principal,
        input: { toolCallId: 'call-1', name: 'report.csv', content: Buffer.from('a,b') },
      })
    }

    beforeEach(() => {
      mocks.resolveReference.mockImplementation(
        async (_principal, input: { workspaceId: string; reference: string; chatId: string }) => {
          const found = input.chatId === 'chat-1' && stored[input.workspaceId]?.[input.reference]
          if (!found) throw Object.assign(new Error('File not found'), { code: 'not_found' })
          return { ...workspace, workspaceId: input.workspaceId, fileId: found.id, file: found }
        }
      )
      fetchBuffer.mockImplementation(async (record: { id: string }) => Buffer.from(record.id))
      loadWorkspace.mockImplementation(async (workspaceId: string) => ({
        ...workspace,
        workspaceId,
      }))
      mocks.createFile.mockImplementation(
        async ({ input }: { input: { workspaceId: string; name: string } }) => ({
          file: { ...file, id: `${input.workspaceId}-saved`, name: input.name },
        })
      )
      mocks.resolveTarget.mockImplementation(
        async (owner: { workspaceId?: string; organizationId?: string }, requested: string) => {
          const allowed = owner.organizationId
            ? chatTargets.has(requested)
            : requested === owner.workspaceId
          if (!allowed) throw Object.assign(new Error('Workspace not found'), { code: 'not_found' })
          return { workspaceId: requested, userId: 'user-1' }
        }
      )
      mocks.readAttachment.mockImplementation(
        async ({
          input,
        }: {
          input: { chatId: string; reference: string; signal?: AbortSignal }
        }) => {
          input.signal?.throwIfAborted()
          if (input.chatId !== 'chat-1' || input.reference !== 'uploads/shot.png')
            throw Object.assign(new Error('Chat attachment not found'), { code: 'not_found' })
          return { name: 'shot.png', buffer: Buffer.from('org-chat-shot') }
        }
      )
    })

    describe('in an organization chat, which has no workspace of its own', () => {
      beforeEach(() => {
        mocks.getRunSegment.mockResolvedValue(organizationRun)
      })

      it('reads from the workspace the call names', async () => {
        mocks.getAsyncToolCall.mockResolvedValue(
          claimedCall('browser_upload_file', { paths: ['files/resume.pdf'] }, 'workspace-2')
        )

        await expect(read()).resolves.toEqual({
          name: 'resume.pdf',
          content: Buffer.from('ws2-resume'),
        })
      })

      it('saves a download into the workspace the call names', async () => {
        mocks.getAsyncToolCall.mockResolvedValue(
          claimedCall('browser_save_download', { downloadId: 'd1' }, 'workspace-2')
        )

        const { file: saved } = await save()

        expect(saved.id).toBe('workspace-2-saved')
      })

      it('tells the model to name a workspace when the call has none', async () => {
        mocks.getAsyncToolCall.mockResolvedValue(
          claimedCall('browser_upload_file', { paths: ['files/resume.pdf'] })
        )

        await expect(read()).rejects.toMatchObject({
          code: 'validation',
          message: expect.stringContaining('workspaceId'),
        })
      })

      it('moves nothing when the named workspace is not a target of the chat', async () => {
        mocks.getAsyncToolCall.mockResolvedValue(
          claimedCall('browser_save_download', { downloadId: 'd1' }, 'workspace-1')
        )

        await expect(save()).rejects.toMatchObject({ code: 'not_found' })
        expect(mocks.claimDownload).not.toHaveBeenCalled()
        expect(mocks.createFile).not.toHaveBeenCalled()
      })

      it("reads the chat's own upload through the chat, with or without a named workspace", async () => {
        mocks.getAsyncToolCall.mockResolvedValue(
          claimedCall('browser_upload_file', { paths: ['uploads/shot.png'] })
        )
        await expect(read()).resolves.toEqual({
          name: 'shot.png',
          content: Buffer.from('org-chat-shot'),
        })

        mocks.getAsyncToolCall.mockResolvedValue(
          claimedCall('browser_upload_file', { paths: ['uploads/shot.png'] }, 'workspace-2')
        )
        await expect(read()).resolves.toEqual({
          name: 'shot.png',
          content: Buffer.from('org-chat-shot'),
        })
      })

      it("stops reading the chat's upload when the desktop's request is aborted", async () => {
        mocks.getAsyncToolCall.mockResolvedValue(
          claimedCall('browser_upload_file', { paths: ['uploads/shot.png'] })
        )
        const aborted = new AbortController()
        aborted.abort(new Error('Request aborted'))

        await expect(
          readBrowserUploadFile.execute({
            principal,
            input: { toolCallId: 'call-1', index: 0 },
            request: { headers: new Headers(), signal: aborted.signal },
          })
        ).rejects.toThrow('Request aborted')
      })

      it("refuses an upload the chat's attachment rules refuse", async () => {
        mocks.getAsyncToolCall.mockResolvedValue(
          claimedCall('browser_upload_file', { paths: ['uploads/other.png'] }, 'workspace-2')
        )

        await expect(read()).rejects.toMatchObject({ code: 'not_found' })
      })

      it('conceals a run with neither a workspace nor an organization', async () => {
        mocks.getRunSegment.mockResolvedValue({ ...organizationRun, organizationId: null })
        mocks.getAsyncToolCall.mockResolvedValue(
          claimedCall('browser_upload_file', { paths: ['files/resume.pdf'] }, 'workspace-2')
        )

        await expect(read()).rejects.toMatchObject({ code: 'not_found' })
      })
    })

    describe('in a workspace chat', () => {
      it("reads the chat's upload as a chat upload in its workspace", async () => {
        mocks.getAsyncToolCall.mockResolvedValue(
          claimedCall('browser_upload_file', { paths: ['uploads/shot.png'] })
        )

        await expect(read()).resolves.toEqual({
          name: 'shot.png',
          content: Buffer.from('ws1-chat-shot'),
        })
      })

      it('stays in its own workspace whatever its arguments say', async () => {
        mocks.getAsyncToolCall.mockResolvedValue(
          claimedCall('browser_upload_file', {
            paths: ['files/resume.pdf'],
            workspaceId: 'workspace-2',
          })
        )

        await expect(read()).resolves.toEqual({
          name: 'resume.pdf',
          content: Buffer.from('ws1-resume'),
        })
      })

      it('refuses a call whose target is another workspace', async () => {
        mocks.getAsyncToolCall.mockResolvedValue(
          claimedCall('browser_upload_file', { paths: ['files/resume.pdf'] }, 'workspace-2')
        )

        await expect(read()).rejects.toMatchObject({ code: 'not_found' })
      })
    })
  })
})
