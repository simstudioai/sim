/** @vitest-environment node */
import {
  readWorkspaceFileMetadataMock,
  readWorkspaceFileMetadataMockFns,
} from '@sim/testing/mocks/read-workspace-file-metadata.mock'
import { beforeEach, expect, it, vi } from 'vitest'

vi.mock(
  '@/lib/workspace-files/application/read-workspace-file-metadata',
  () => readWorkspaceFileMetadataMock
)

import { workspaceFileOwnerAdapter } from '@/lib/mothership/file-owners/workspace'

const readMetadata = readWorkspaceFileMetadataMockFns.mockReadWorkspaceFileMetadata
const ingress = { userId: 'user', userIsActing: true, workspaceId: 'workspace', chatId: 'chat' }

beforeEach(() => {
  readMetadata.mockReset()
})

it('refuses a file owned by another workspace before reading its metadata', async () => {
  await expect(
    workspaceFileOwnerAdapter.readChatMetadata(ingress, {
      owner: { entityType: 'workspace', entityId: 'other-workspace' },
      fileId: 'file',
    })
  ).rejects.toMatchObject({ code: 'not_found' })
  expect(readMetadata).not.toHaveBeenCalled()
})
