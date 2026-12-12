/**
 * Tests for the admin workspace import route.
 *
 * The import creates one folder per path segment through `ensureImportFolder`, a raw insert
 * that used to bypass the `MAX_FOLDERS_PER_WORKSPACE` ceiling the capped folder readers
 * materialize under. These pin that the ceiling is enforced and surfaces as a 409, and that
 * an import body over the proxy limit or a malformed multipart body is refused, not parsed.
 */
import { createMockRequest, queueTableRows, resetDbChainMock, schemaMock } from '@sim/testing'
import { createRouteContext } from '@sim/testing/helpers/http'
import { resetEnvMock, setEnv } from '@sim/testing/mocks/env.mock'
import { rateLimiterMock } from '@sim/testing/mocks/rate-limiter.mock'
import {
  workflowsPersistenceUtilsMock,
  workflowsPersistenceUtilsMockFns,
} from '@sim/testing/mocks/workflows-persistence-utils.mock'
import { workflowsUtilsMock, workflowsUtilsMockFns } from '@sim/testing/mocks/workflows-utils.mock'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { MAX_FOLDERS_PER_WORKSPACE } from '@/lib/folders/constants'

const {
  mockParseWorkflowJson,
  mockExtractWorkflowName,
  mockPrepareWorkflowStateForPersistence,
  mockNormalizeImportedVariables,
} = vi.hoisted(() => ({
  mockParseWorkflowJson: vi.fn(),
  mockExtractWorkflowName: vi.fn(),
  mockPrepareWorkflowStateForPersistence: vi.fn(),
  mockNormalizeImportedVariables: vi.fn(),
}))

vi.mock('@/lib/core/rate-limiter', () => rateLimiterMock)
vi.mock('@/lib/workflows/operations/import-export', () => ({
  parseWorkflowJson: mockParseWorkflowJson,
  extractWorkflowName: mockExtractWorkflowName,
  extractWorkflowsFromZip: vi.fn(),
}))
vi.mock('@/lib/workflows/persistence/prepare-state', () => ({
  prepareWorkflowStateForPersistence: mockPrepareWorkflowStateForPersistence,
}))
vi.mock('@/lib/workflows/persistence/utils', () => workflowsPersistenceUtilsMock)
vi.mock('@/lib/workflows/utils', () => workflowsUtilsMock)
vi.mock('@/lib/workflows/variables/parse', () => ({
  normalizeImportedVariables: mockNormalizeImportedVariables,
}))

import { POST } from '@/app/api/v1/admin/workspaces/[id]/import/route'

const { mockSaveWorkflowToNormalizedTables } = workflowsPersistenceUtilsMockFns
const { mockDeduplicateWorkflowName } = workflowsUtilsMockFns

const ADMIN_KEY = 'test-admin-key'
const WORKSPACE_ID = 'ws-1'
const routeContext = createRouteContext({ id: WORKSPACE_ID })

const FULL_MESSAGE =
  'This workspace has reached its limit of 10,000 workflow folders. Delete folders you no longer need before creating another one.'

function importRequest() {
  return createMockRequest(
    'POST',
    { workflows: [{ content: '{}', name: 'Report', folderPath: ['Reports'] }] },
    { 'content-type': 'application/json', 'x-admin-key': ADMIN_KEY },
    `http://localhost:3000/api/v1/admin/workspaces/${WORKSPACE_ID}/import`
  )
}

const PROXY_BODY_LIMIT = 10 * 1024 * 1024

/**
 * An import request whose declared `content-length` is independent of the bytes attached, so the
 * size guard sees an oversized body without the test buffering one.
 */
function rawImportRequest(contentType: string, body: string, contentLength = body.length) {
  return createMockRequest({
    method: 'POST',
    url: `/api/v1/admin/workspaces/${WORKSPACE_ID}/import`,
    rawBody: body,
    headers: {
      'content-type': contentType,
      'content-length': String(contentLength),
      'x-admin-key': ADMIN_KEY,
    },
  })
}

/**
 * Queues the two lookups `ensureImportFolder` runs before it inserts — the lock-free reuse
 * probe and the re-check under the folder mutation lock — then the ceiling count.
 */
function queueFolderCreateReads(activeFolderCount: number) {
  queueTableRows(schemaMock.folder, [])
  queueTableRows(schemaMock.folder, [])
  queueTableRows(schemaMock.folder, [{ total: activeFolderCount }])
}

describe('admin workspace import POST', () => {
  afterAll(resetEnvMock)

  beforeEach(() => {
    setEnv({ ADMIN_API_KEY: ADMIN_KEY })
    resetDbChainMock()
    queueTableRows(schemaMock.workspace, [
      { id: WORKSPACE_ID, name: 'Workspace', ownerId: 'owner-1', billedAccountUserId: null },
    ])
    mockParseWorkflowJson.mockReturnValue({ data: { blocks: {}, edges: [] }, errors: [] })
    mockExtractWorkflowName.mockReturnValue('Report')
    mockPrepareWorkflowStateForPersistence.mockReturnValue({ state: {}, warnings: [] })
    mockSaveWorkflowToNormalizedTables.mockResolvedValue({ success: true })
    mockDeduplicateWorkflowName.mockResolvedValue('Report')
    mockNormalizeImportedVariables.mockReturnValue({})
  })

  /**
   * The whole import fails rather than recording N identical per-workflow errors behind a
   * 200: a full folder tree is a property of the workspace, not of any one workflow.
   */
  it('refuses the import with a 409 once the workspace is at the folder ceiling', async () => {
    queueFolderCreateReads(MAX_FOLDERS_PER_WORKSPACE)

    const response = await POST(importRequest(), routeContext)

    expect(response.status).toBe(409)
    await expect(response.json()).resolves.toEqual({
      error: { code: 'CONFLICT', message: FULL_MESSAGE },
    })
  })

  it.each([
    ['a raw ZIP', 'application/zip'],
    ['a multipart upload', 'multipart/form-data; boundary=import'],
  ])('refuses %s over the proxy ceiling with a 413 before reading it', async (_, contentType) => {
    const response = await POST(
      rawImportRequest(contentType, 'archive', PROXY_BODY_LIMIT + 1),
      routeContext
    )

    expect(response.status).toBe(413)
    await expect(response.json()).resolves.toEqual({
      error: `Request body exceeds the maximum allowed size of ${PROXY_BODY_LIMIT} bytes`,
    })
  })

  it('answers a malformed multipart body with a 400', async () => {
    const response = await POST(
      rawImportRequest('multipart/form-data; boundary=import', 'not a multipart body'),
      routeContext
    )

    expect(response.status).toBe(400)
    await expect(response.json()).resolves.toMatchObject({
      error: { code: 'BAD_REQUEST', message: 'Request body must be valid multipart form data' },
    })
  })
})
