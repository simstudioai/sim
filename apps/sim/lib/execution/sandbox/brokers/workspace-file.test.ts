import { createSessionPrincipal } from '@sim/testing/factories/principal.factory'
import {
  readWorkspaceFileContentMock,
  readWorkspaceFileContentMockFns,
} from '@sim/testing/mocks/read-workspace-file-content.mock'
import { describe, expect, it, vi } from 'vitest'

vi.mock(
  '@/lib/workspace-files/application/read-workspace-file-content',
  () => readWorkspaceFileContentMock
)

import { workspaceFileBroker } from '@/lib/execution/sandbox/brokers/workspace-file'

const mockReadContent = readWorkspaceFileContentMockFns.mockReadWorkspaceFileContent
const CONTEXT = {
  workspaceId: 'workspace-1',
  requestId: 'request-1',
  filePrincipal: createSessionPrincipal(),
}

function workspaceFileRecord(version: number) {
  const timestamp = new Date(`2026-08-05T00:00:0${version}.000Z`)
  return {
    id: 'file-1',
    workspaceId: CONTEXT.workspaceId,
    name: 'reference.png',
    key: `workspace/${CONTEXT.workspaceId}/reference-v${version}.png`,
    path: `/api/files/serve/reference-v${version}.png`,
    size: version,
    type: 'image/png',
    uploadedBy: 'user-1',
    uploadedAt: timestamp,
    updatedAt: timestamp,
    contentUpdatedAt: timestamp,
    storageContext: 'workspace' as const,
  }
}

describe('workspaceFileBroker', () => {
  it('resolves and verifies the current file version on every broker call', async () => {
    const first = workspaceFileRecord(1)
    const second = workspaceFileRecord(2)
    mockReadContent
      .mockResolvedValueOnce({ file: first, content: Buffer.from('first') })
      .mockResolvedValueOnce({ file: second, content: Buffer.from('second') })
    const onWorkspaceFileAccess = vi.fn()
    const context = { ...CONTEXT, onWorkspaceFileAccess }

    await expect(workspaceFileBroker.handle(context, { fileId: 'file-1' })).resolves.toEqual({
      dataUri: `data:image/png;base64,${Buffer.from('first').toString('base64')}`,
    })
    await expect(workspaceFileBroker.handle(context, { fileId: 'file-1' })).resolves.toEqual({
      dataUri: `data:image/png;base64,${Buffer.from('second').toString('base64')}`,
    })

    expect(onWorkspaceFileAccess).toHaveBeenNthCalledWith(1, {
      fileId: first.id,
      key: first.key,
      context: 'workspace',
      contentUpdatedAt: first.contentUpdatedAt,
    })
    expect(onWorkspaceFileAccess).toHaveBeenNthCalledWith(2, {
      fileId: second.id,
      key: second.key,
      context: 'workspace',
      contentUpdatedAt: second.contentUpdatedAt,
    })
  })

  it('does not report a file access when reading its bytes fails', async () => {
    const record = workspaceFileRecord(1)
    mockReadContent.mockRejectedValue(new Error('read failed'))
    const onWorkspaceFileAccess = vi.fn()

    await expect(
      workspaceFileBroker.handle({ ...CONTEXT, onWorkspaceFileAccess }, { fileId: record.id })
    ).rejects.toThrow('read failed')
    expect(onWorkspaceFileAccess).not.toHaveBeenCalled()
  })

  it('reads as its principal, and reads nothing without one', async () => {
    const record = workspaceFileRecord(1)
    mockReadContent.mockResolvedValue({ file: record, content: Buffer.from('bytes') })

    await expect(
      workspaceFileBroker.handle({ ...CONTEXT, filePrincipal: undefined }, { fileId: record.id })
    ).rejects.toThrow('requires an authorized workspace file principal')
    expect(mockReadContent).not.toHaveBeenCalled()

    await workspaceFileBroker.handle(CONTEXT, { fileId: record.id })
    const [{ principal, input }] = mockReadContent.mock.calls[0]
    expect(principal).toBe(CONTEXT.filePrincipal)
    expect(input).toMatchObject({ fileId: record.id, assertedWorkspaceId: 'workspace-1' })
  })
})
