import type { Principal, WorkflowExecutionPrincipal } from '@sim/auth/principal'
import { createLogger } from '@sim/logger'
import {
  createDelegatedPrincipal,
  createExecutorPrincipal,
  createSessionPrincipal,
} from '@sim/testing/factories/principal.factory'
import { filesAuthorizationMock } from '@sim/testing/mocks/files-authorization.mock'
import {
  readWorkspaceFileContentMock,
  readWorkspaceFileContentMockFns,
} from '@sim/testing/mocks/read-workspace-file-content.mock'
import { storageServiceMock, storageServiceMockFns } from '@sim/testing/mocks/storage-service.mock'
import {
  uploadsMetadataMock,
  uploadsMetadataMockFns,
} from '@sim/testing/mocks/uploads-metadata.mock'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/uploads/core/storage-service', () => storageServiceMock)
vi.mock('@/lib/uploads/server/metadata', () => uploadsMetadataMock)
vi.mock('@/lib/uploads/contexts/execution/file-manager', () => ({
  downloadExecutionFile: storageServiceMockFns.mockDownloadFile,
}))
vi.mock(
  '@/lib/workspace-files/application/read-workspace-file-content',
  () => readWorkspaceFileContentMock
)
vi.mock('@/app/api/files/authorization', () => filesAuthorizationMock)

import { downloadServableFileFromStorage } from '@/lib/uploads/utils/file.server'

const mockReadContent = readWorkspaceFileContentMockFns.mockReadWorkspaceFileContent
const WORKSPACE_ID = '2f1d8c3e-5b6a-4c7d-8e9f-0a1b2c3d4e5f'
const PAGE = '---\ntitle: Report\n---\n\n![Chart](/api/files/view/chart-1)\n'
const INLINED = `src="data:image/png;base64,${Buffer.from('chart').toString('base64')}"`
const KEYS = {
  run: `execution/${WORKSPACE_ID}/3f2e9d4c-6a7b-4d8e-9f0a-1b2c3d4e5f6a/4a3b2c1d-7e8f-4a9b-8c0d-1e2f3a4b5c6d/report.html`,
  workspace: `workspace/${WORKSPACE_ID}/report.html`,
  chat: `workspace/${WORKSPACE_ID}/chat-upload.html`,
}

function runStartedBy(principal: WorkflowExecutionPrincipal): Principal {
  return createExecutorPrincipal({
    workspaceId: WORKSPACE_ID,
    subjectUserId: undefined,
    delegationContext: { kind: 'workflow_execution', workflowId: 'workflow-1', principal },
  })
}

const publicRun = runStartedBy({
  kind: 'system',
  serviceId: 'public_api',
  workspaceId: WORKSPACE_ID,
  workflowId: 'workflow-1',
})
const workspaceKeyRun = runStartedBy({
  kind: 'workspace_api_key',
  workspaceId: WORKSPACE_ID,
  keyId: 'key-1',
  access: 'write',
})
const standInRun = createExecutorPrincipal({
  workspaceId: WORKSPACE_ID,
  delegationContext: {
    kind: 'workflow_execution',
    workflowId: 'workflow-1',
    governedSubject: { userId: 'user-1', holdsGrants: false },
  },
})
const standInChat = createDelegatedPrincipal({ serviceId: 'copilot', userIsActing: false })

async function render(key: string, reader: Principal | null) {
  const { buffer } = await downloadServableFileFromStorage(
    { id: 'page-1', name: 'report.html', key, url: '', type: 'text/html', size: PAGE.length },
    'request-1',
    createLogger('test'),
    { maxBytes: 32 * 1024 * 1024, reader: () => reader }
  )
  return buffer.toString('utf8')
}

describe('files embedded in a rendered page', () => {
  beforeEach(() => {
    storageServiceMockFns.mockDownloadFile.mockResolvedValue(Buffer.from(PAGE))
    uploadsMetadataMockFns.mockResolveStoredFileOwner.mockImplementation(async (key: string) => ({
      context: key === KEYS.chat ? 'mothership' : 'workspace',
      workspaceId: WORKSPACE_ID,
    }))
    mockReadContent.mockResolvedValue({
      file: {
        id: 'chart-1',
        key: `workspace/${WORKSPACE_ID}/chart.png`,
        type: 'image/png',
        storageContext: 'workspace',
        updatedAt: new Date('2026-01-01T00:00:00Z'),
      },
      content: Buffer.from('chart'),
    })
  })

  it.each([
    ['a signed-in person opens a page a run made', KEYS.run, createSessionPrincipal()],
    ['a workspace key starts the run that made the page', KEYS.run, workspaceKeyRun],
    ['a run nobody signed in for sends a workspace page', KEYS.workspace, publicRun],
  ])('are inlined when %s', async (_case, key, reader) => {
    expect(await render(key, reader)).toContain(INLINED)
    expect(mockReadContent).toHaveBeenCalledWith(expect.objectContaining({ principal: reader }))
  })

  it.each([
    ['the page is rendered for nobody', KEYS.workspace, null],
    ['nobody signed in for the run that holds the page', KEYS.run, publicRun],
    ['the run only stands in for its user', KEYS.run, standInRun],
    ['a chat answers someone Sim could not identify', KEYS.chat, standInChat],
  ])('stay URLs, unread, when %s', async (_case, key, reader) => {
    const html = await render(key, reader)

    expect(html).toContain('/api/files/view/chart-1"')
    expect(html).not.toContain(INLINED)
    expect(mockReadContent).not.toHaveBeenCalled()
  })
})
