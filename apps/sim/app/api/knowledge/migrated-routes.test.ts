import { authMockFns, createMockRequest } from '@sim/testing'
import { createRouteContext } from '@sim/testing/helpers/http'
import {
  knowledgeBaseUseCasesMock,
  knowledgeBaseUseCasesMockFns,
} from '@sim/testing/mocks/knowledge-base-use-cases.mock'
import { knowledgeSearchUseCaseMock } from '@sim/testing/mocks/knowledge-search-use-case.mock'
import { posthogServerMock } from '@sim/testing/mocks/posthog-server.mock'
import { telemetryMock } from '@sim/testing/mocks/telemetry.mock'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  useCase: (id: string, execute: ReturnType<typeof vi.fn>) => ({ operation: { id }, execute }),
  createUpload: vi.fn(),
  issueParts: vi.fn(),
  completeUpload: vi.fn(),
  cancelUpload: vi.fn(),
}))

vi.mock('@/lib/knowledge/application/knowledge-bases', () => knowledgeBaseUseCasesMock)

vi.mock('@/lib/knowledge/application/search', () => knowledgeSearchUseCaseMock)

vi.mock('@/lib/knowledge/application/upload-sessions', () => ({
  KnowledgeDocumentUnsupportedMediaTypeError: class extends Error {},
  createKnowledgeDocumentUpload: mocks.useCase(
    'knowledge.documents.upload.create',
    mocks.createUpload
  ),
  issueKnowledgeDocumentUploadParts: mocks.useCase(
    'knowledge.documents.upload.parts',
    mocks.issueParts
  ),
  completeKnowledgeDocumentUpload: mocks.useCase(
    'knowledge.documents.upload.complete',
    mocks.completeUpload
  ),
  cancelKnowledgeDocumentUpload: mocks.useCase(
    'knowledge.documents.upload.cancel',
    mocks.cancelUpload
  ),
}))

vi.mock('@/lib/core/telemetry', () => telemetryMock)

vi.mock('@/lib/posthog/server', () => posthogServerMock)

import { GET as readKnowledgeBase } from '@/app/api/knowledge/[id]/route'

const { mockReadInternalKnowledgeBaseExecute } = knowledgeBaseUseCasesMockFns

const session = {
  user: { id: 'user-1', email: 'user@example.com', name: 'User' },
  session: { id: 'session-1' },
}

describe('migrated internal Knowledge routes', () => {
  beforeEach(() => {
    authMockFns.mockGetSession.mockResolvedValue(session)
  })

  it('renders unknown knowledge base failures safely', async () => {
    mockReadInternalKnowledgeBaseExecute.mockRejectedValue(new Error('postgres password=secret'))
    const response = await readKnowledgeBase(
      createMockRequest('GET'),
      createRouteContext({ id: 'knowledge-1' })
    )

    expect(response.status).toBe(500)
    await expect(response.json()).resolves.toEqual({ error: 'Failed to fetch knowledge base' })
  })
})
