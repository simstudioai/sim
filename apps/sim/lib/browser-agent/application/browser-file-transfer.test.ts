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

  describe('in an organization chat, which has no workspace of its own', () => {
    const organizationRun = {
      id: 'run-1',
      userId: 'user-1',
      workspaceId: null,
      organizationId: 'org-1',
      chatId: 'chat-1',
    }

    beforeEach(() => {
      mocks.getRunSegment.mockResolvedValue(organizationRun)
      mocks.resolveTarget.mockResolvedValue({ workspaceId: 'workspace-2', userId: 'user-1' })
    })

    it('reads from the workspace the call names, once authorized as a target of the chat', async () => {
      mocks.getAsyncToolCall.mockResolvedValue(
        claimedCall('browser_upload_file', { paths: ['files/resume.pdf'] }, 'workspace-2')
      )

      await expect(
        readBrowserUploadFile.execute({ principal, input: { toolCallId: 'call-1', index: 0 } })
      ).resolves.toEqual({ name: file.name, content: Buffer.from('pdf') })

      expect(mocks.resolveTarget).toHaveBeenCalledWith(
        { userId: 'user-1', chatId: 'chat-1', workspaceId: undefined, organizationId: 'org-1' },
        'workspace-2'
      )
      expect(mocks.resolveReference).toHaveBeenCalledWith(
        principal,
        { workspaceId: 'workspace-2', reference: 'files/resume.pdf', chatId: 'chat-1' },
        { includeChatUploads: true }
      )
    })

    it('saves a download into the workspace the call names', async () => {
      mocks.getAsyncToolCall.mockResolvedValue(
        claimedCall('browser_save_download', { downloadId: 'd1' }, 'workspace-2')
      )

      await saveBrowserDownload.execute({
        principal,
        input: { toolCallId: 'call-1', name: 'report.csv', content: Buffer.from('a,b') },
      })

      expect(loadWorkspace).toHaveBeenCalledWith('workspace-2')
      expect(mocks.createFile).toHaveBeenCalledOnce()
    })

    it('tells the model to name a workspace when the call has none', async () => {
      mocks.getAsyncToolCall.mockResolvedValue(
        claimedCall('browser_upload_file', { paths: ['files/resume.pdf'] })
      )

      await expect(
        readBrowserUploadFile.execute({ principal, input: { toolCallId: 'call-1', index: 0 } })
      ).rejects.toMatchObject({
        code: 'validation',
        message: expect.stringContaining('workspaceId'),
      })
      expect(mocks.resolveTarget).not.toHaveBeenCalled()
      expect(mocks.resolveReference).not.toHaveBeenCalled()
    })

    it('moves nothing when the named workspace is not a target of the chat', async () => {
      mocks.getAsyncToolCall.mockResolvedValue(
        claimedCall('browser_save_download', { downloadId: 'd1' }, 'workspace-9')
      )
      mocks.resolveTarget.mockRejectedValue(
        Object.assign(new Error('Workspace not found'), { code: 'not_found' })
      )

      await expect(
        saveBrowserDownload.execute({
          principal,
          input: { toolCallId: 'call-1', name: 'report.csv', content: Buffer.from('a,b') },
        })
      ).rejects.toMatchObject({ code: 'not_found' })
      expect(mocks.claimDownload).not.toHaveBeenCalled()
      expect(mocks.createFile).not.toHaveBeenCalled()
    })

    it("reads the chat's own upload through the chat, with no workspace named", async () => {
      mocks.getAsyncToolCall.mockResolvedValue(
        claimedCall('browser_upload_file', { paths: ['uploads/shot.png'] })
      )
      mocks.readAttachment.mockResolvedValue({ name: 'shot.png', buffer: Buffer.from('png') })

      await expect(
        readBrowserUploadFile.execute({ principal, input: { toolCallId: 'call-1', index: 0 } })
      ).resolves.toEqual({ name: 'shot.png', content: Buffer.from('png') })

      expect(mocks.readAttachment).toHaveBeenCalledWith({
        principal,
        input: { chatId: 'chat-1', reference: 'uploads/shot.png', maxBytes: 100 * 1024 * 1024 },
      })
      expect(mocks.resolveTarget).not.toHaveBeenCalled()
      expect(mocks.resolveReference).not.toHaveBeenCalled()
    })

    it("refuses an upload the chat's attachment rules refuse", async () => {
      mocks.getAsyncToolCall.mockResolvedValue(
        claimedCall('browser_upload_file', { paths: ['uploads/shot.png'] }, 'workspace-2')
      )
      mocks.readAttachment.mockRejectedValue(
        Object.assign(new Error('Chat attachment not found'), { code: 'not_found' })
      )

      await expect(
        readBrowserUploadFile.execute({ principal, input: { toolCallId: 'call-1', index: 0 } })
      ).rejects.toMatchObject({ code: 'not_found' })
      expect(mocks.resolveReference).not.toHaveBeenCalled()
    })

    it('conceals a run with neither a workspace nor an organization', async () => {
      mocks.getRunSegment.mockResolvedValue({ ...organizationRun, organizationId: null })
      mocks.getAsyncToolCall.mockResolvedValue(
        claimedCall('browser_upload_file', { paths: ['files/resume.pdf'] }, 'workspace-2')
      )

      await expect(
        readBrowserUploadFile.execute({ principal, input: { toolCallId: 'call-1', index: 0 } })
      ).rejects.toMatchObject({ code: 'not_found' })
      expect(mocks.resolveTarget).not.toHaveBeenCalled()
    })
  })

  it("reads a workspace chat's upload as a chat upload in its workspace", async () => {
    mocks.getAsyncToolCall.mockResolvedValue(
      claimedCall('browser_upload_file', { paths: ['uploads/shot.png'] })
    )

    await readBrowserUploadFile.execute({ principal, input: { toolCallId: 'call-1', index: 0 } })

    expect(mocks.readAttachment).not.toHaveBeenCalled()
    expect(mocks.resolveReference).toHaveBeenCalledWith(
      principal,
      { workspaceId: 'workspace-1', reference: 'uploads/shot.png', chatId: 'chat-1' },
      { includeChatUploads: true }
    )
  })

  it('keeps a workspace chat in its own workspace whatever its arguments say', async () => {
    mocks.getAsyncToolCall.mockResolvedValue(
      claimedCall('browser_upload_file', { paths: ['files/resume.pdf'], workspaceId: 'other' })
    )

    await readBrowserUploadFile.execute({ principal, input: { toolCallId: 'call-1', index: 0 } })

    expect(mocks.resolveTarget).not.toHaveBeenCalled()
    expect(mocks.resolveReference).toHaveBeenCalledWith(
      principal,
      { workspaceId: 'workspace-1', reference: 'files/resume.pdf', chatId: 'chat-1' },
      { includeChatUploads: true }
    )
  })

  it('checks a workspace chat call that names a workspace against the chat', async () => {
    mocks.getAsyncToolCall.mockResolvedValue(
      claimedCall('browser_upload_file', { paths: ['files/resume.pdf'] }, 'other')
    )
    mocks.resolveTarget.mockRejectedValue(
      Object.assign(new Error('Workspace not found in this conversation'), { code: 'not_found' })
    )

    await expect(
      readBrowserUploadFile.execute({ principal, input: { toolCallId: 'call-1', index: 0 } })
    ).rejects.toMatchObject({ code: 'not_found' })
    expect(mocks.resolveTarget).toHaveBeenCalledWith(
      { userId: 'user-1', chatId: 'chat-1', workspaceId: 'workspace-1', organizationId: undefined },
      'other'
    )
    expect(mocks.resolveReference).not.toHaveBeenCalled()
  })
})
