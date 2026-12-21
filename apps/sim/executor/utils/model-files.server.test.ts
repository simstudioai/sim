import type { DelegatedPrincipal } from '@sim/auth/principal'
import { createExecutionContext } from '@sim/testing'
import {
  createDelegatedPrincipal,
  createExecutorPrincipal,
} from '@sim/testing/factories/principal.factory'
import {
  executorPrincipalMock,
  executorPrincipalMockFns,
} from '@sim/testing/mocks/executor-principal.mock'
import {
  readWorkspaceFileContentMock,
  readWorkspaceFileContentMockFns,
} from '@sim/testing/mocks/read-workspace-file-content.mock'
import { storageServiceMock, storageServiceMockFns } from '@sim/testing/mocks/storage-service.mock'
import { uploadsMetadataMock } from '@sim/testing/mocks/uploads-metadata.mock'
import {
  workspaceFileSecretProvenanceMock,
  workspaceFileSecretProvenanceMockFns,
} from '@sim/testing/mocks/workspace-file-secret-provenance.mock'
import { describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/internal/principals/executor', () => executorPrincipalMock)
vi.mock('@/lib/uploads/core/storage-service', () => storageServiceMock)
vi.mock('@/lib/uploads/server/metadata', () => uploadsMetadataMock)
vi.mock(
  '@/lib/uploads/contexts/workspace/file-secret-provenance',
  () => workspaceFileSecretProvenanceMock
)
vi.mock('@/lib/uploads/contexts/execution/file-manager', () => ({
  downloadExecutionFile: storageServiceMockFns.mockDownloadFile,
}))
vi.mock(
  '@/lib/workspace-files/application/read-workspace-file-content',
  () => readWorkspaceFileContentMock
)

import type { ExecutionContext } from '@/executor/types'
import { hydrateFilesForModel } from '@/executor/utils/model-files.server'

const mockReadContent = readWorkspaceFileContentMockFns.mockReadWorkspaceFileContent
const WORKSPACE_ID = '2f1d8c3e-5b6a-4c7d-8e9f-0a1b2c3d4e5f'
const WORKFLOW_ID = '3f2e9d4c-6a7b-4d8e-9f0a-1b2c3d4e5f6a'
const EXECUTION_ID = '4a3b2c1d-7e8f-4a9b-8c0d-1e2f3a4b5c6d'
const PAGE = '---\ntitle: Report\n---\n\n![Chart](/api/files/view/chart-1)\n'

describe('hydrateFilesForModel', () => {
  it("keeps a page's images in a run that outlives the Chat turn that started it", async () => {
    const chat = createDelegatedPrincipal({
      workspaceId: WORKSPACE_ID,
      expiresAt: new Date(Date.now() - 1000),
    })
    const run = createExecutorPrincipal({
      workspaceId: WORKSPACE_ID,
      expiresAt: new Date(Date.now() + 60_000),
      delegationContext: {
        kind: 'workflow_execution',
        workflowId: WORKFLOW_ID,
        principal: chat,
      },
    })
    executorPrincipalMockFns.mockCreateExecutorPrincipalFromExecutionContext.mockResolvedValue(run)
    workspaceFileSecretProvenanceMockFns.mockImportWorkspaceFileSecretProvenanceForModelView.mockResolvedValue(
      true
    )
    storageServiceMockFns.mockDownloadFile.mockResolvedValue(Buffer.from(PAGE))
    mockReadContent.mockImplementation(async ({ principal }: { principal: DelegatedPrincipal }) => {
      if (principal.expiresAt.getTime() <= Date.now()) throw new Error('Delegation expired')
      return {
        file: {
          id: 'chart-1',
          key: `workspace/${WORKSPACE_ID}/chart.png`,
          type: 'image/png',
          updatedAt: new Date('2026-01-01T00:00:00Z'),
        },
        content: Buffer.from('chart'),
      }
    })
    const context: ExecutionContext = {
      ...createExecutionContext({ workflowId: WORKFLOW_ID }),
      workspaceId: WORKSPACE_ID,
      executionId: EXECUTION_ID,
      principal: chat,
      executorDelegationOrigin: { workflowId: WORKFLOW_ID, principal: chat },
    }

    const [page] = await hydrateFilesForModel(
      context,
      [
        {
          id: 'page-1',
          name: 'report.html',
          key: `execution/${WORKSPACE_ID}/${WORKFLOW_ID}/${EXECUTION_ID}/report.html`,
          url: '',
          type: 'text/html',
          size: PAGE.length,
        },
      ],
      { maxBytes: 4 * 1024 * 1024 }
    )

    expect(Buffer.from(page?.base64 ?? '', 'base64').toString('utf8')).toContain(
      `src="data:image/png;base64,${Buffer.from('chart').toString('base64')}"`
    )
  })
})
