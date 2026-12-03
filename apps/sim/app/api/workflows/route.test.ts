import {
  auditMock,
  createMockRequest,
  dbChainMockFns,
  hybridAuthMockFns,
  permissionsMock,
  permissionsMockFns,
  queueTableRows,
  resetDbChainMock,
  schemaMock,
  workflowAuthzMockFns,
  workflowsApiUtilsMock,
  workflowsPersistenceUtilsMock,
  workflowsPersistenceUtilsMockFns,
} from '@sim/testing'
import { telemetryMock } from '@sim/testing/mocks/telemetry.mock'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'

const mockGetUserEntityPermissions = permissionsMockFns.mockGetUserEntityPermissions

vi.mock('@sim/audit', () => auditMock)

vi.mock('@/lib/workspaces/permissions/utils', () => permissionsMock)

vi.mock('@/app/api/workflows/utils', () => workflowsApiUtilsMock)

vi.mock('@/lib/core/telemetry', () => telemetryMock)

vi.mock('@/lib/workflows/defaults', () => ({
  buildDefaultWorkflowArtifacts: vi.fn().mockReturnValue({
    workflowState: { blocks: {}, edges: [], loops: {}, parallels: {} },
    subBlockValues: {},
    startBlockId: 'start-block-id',
  }),
}))

vi.mock('@/lib/workflows/persistence/utils', () => workflowsPersistenceUtilsMock)

import { listWorkflowsContract } from '@/lib/api/contracts/workflows'
import { cursorRoute, cursorScopeKey } from '@/lib/api/cursor-binding'
import { writeSortedCursor } from '@/app/api/v2/lib/response'
import { GET, POST } from '@/app/api/workflows/route'

describe('Workflows API Route - POST ordering', () => {
  afterAll(() => {
    resetDbChainMock()
  })

  beforeEach(() => {
    resetDbChainMock()
    queueTableRows(schemaMock.workspace, [
      { archivedAt: null, forkSyncNewWorkflowsExcluded: false },
    ])

    vi.stubGlobal('crypto', {
      randomUUID: vi.fn().mockReturnValue('workflow-new-id'),
    })

    hybridAuthMockFns.mockCheckSessionOrInternalAuth.mockResolvedValue({
      success: true,
      userId: 'user-123',
      userName: 'Test User',
      userEmail: 'test@example.com',
    })
    mockGetUserEntityPermissions.mockResolvedValue('write')
    workflowAuthzMockFns.mockAssertFolderMutable.mockResolvedValue(undefined)
    workflowsPersistenceUtilsMockFns.mockSaveWorkflowToNormalizedTables.mockResolvedValue({
      success: true,
    })
  })

  it('rejects creating a workflow inside a locked folder', async () => {
    const { FolderLockedError } = await import('@sim/platform-authz/workflow')
    workflowAuthzMockFns.mockAssertFolderMutable.mockRejectedValueOnce(
      new FolderLockedError('Folder is locked')
    )

    const req = createMockRequest('POST', {
      name: 'New Workflow',
      description: 'desc',
      workspaceId: 'workspace-123',
      folderId: 'locked-folder',
    })

    const response = await POST(req)
    expect(response.status).toBe(423)
    expect(dbChainMockFns.insert).not.toHaveBeenCalled()
  })

  it('uses top insertion against mixed siblings (folders + workflows)', async () => {
    queueTableRows(schemaMock.workflow, [])
    queueTableRows(schemaMock.workflow, [{ minOrder: 5 }])
    queueTableRows(schemaMock.folder, [{ minOrder: 2 }])

    const req = createMockRequest('POST', {
      name: 'New Workflow',
      description: 'desc',
      workspaceId: 'workspace-123',
      folderId: null,
    })

    const response = await POST(req)
    const data = await response.json()
    expect(response.status).toBe(200)
    expect(data.sortOrder).toBe(1)
    expect(dbChainMockFns.values).toHaveBeenCalledWith(expect.objectContaining({ sortOrder: 1 }))
  })
})

/** One row of the workflow list, shaped as the `listColumns` projection. */
const workflowListRow = (id: string, sortOrder: number) => ({
  id,
  name: `Workflow ${id}`,
  description: null,
  workspaceId: 'ws-1',
  folderId: null,
  sortOrder,
  createdAt: new Date(Date.UTC(2026, 0, 1, 0, sortOrder, 0)),
  updatedAt: new Date(Date.UTC(2026, 0, 1, 0, sortOrder, 0)),
  archivedAt: null,
  locked: false,
  forkSyncExcluded: false,
  isDeployed: false,
})

describe('Workflows API Route - GET pagination', () => {
  beforeEach(() => {
    permissionsMockFns.mockWorkspaceExists.mockResolvedValue(true)
  })

  const getWorkflows = (searchParams: Record<string, string>) =>
    GET(createMockRequest({ method: 'GET', url: '/api/workflows', searchParams }))

  it('returns one page with nextCursor null when the workspace fits in a page', async () => {
    queueTableRows(schemaMock.workflow, [workflowListRow('w-1', 1), workflowListRow('w-2', 2)])

    const response = await getWorkflows({ workspaceId: 'ws-1' })
    const data = await response.json()
    expect(response.status).toBe(200)
    expect(data.data).toHaveLength(2)
    expect(data.nextCursor).toBeNull()
  })

  it('caps the page at limit and returns a cursor when more workflows remain', async () => {
    const rows = Array.from({ length: 51 }, (_, i) => workflowListRow(`w-${i + 1}`, i + 1))
    dbChainMockFns.limit.mockResolvedValueOnce(rows)

    const response = await getWorkflows({ workspaceId: 'ws-1', limit: '50' })
    const data = await response.json()
    expect(response.status).toBe(200)
    expect(data.data).toHaveLength(50)
    expect(data.data[49].id).toBe('w-50')
    expect(data.nextCursor).toEqual(expect.any(String))
  })

  /**
   * A cursor minted under one scope must not resume under another: the keys
   * name a position in the first scope's row set, and replaying them under a
   * narrower filter would return a coherent page silently missing every match
   * sorting before that position. The refusal happens at decode time, before
   * the query runs — the same split the v2 workflow list test pins.
   *
   * A full page-two resume through `resumeKeyset` is deliberately not covered
   * here: the mocked schema columns are plain strings, so the timestamp key's
   * `column.getSQLType()` has nothing to call on (see `timestampKey.bind`).
   * That path is covered at the SQL level by `lib/api/list-query.test.ts`
   * (real drizzle columns) and needs a real Postgres read to prove end to end.
   */
  it('refuses a cursor replayed under a different scope', async () => {
    const rows = Array.from({ length: 3 }, (_, i) => workflowListRow(`w-${i + 1}`, i + 1))
    dbChainMockFns.limit.mockResolvedValueOnce(rows)

    const first = await getWorkflows({ workspaceId: 'ws-1', limit: '2' })
    const firstData = await first.json()
    expect(first.status).toBe(200)
    expect(firstData.data).toHaveLength(2)
    expect(firstData.nextCursor).toEqual(expect.any(String))

    const replayed = await getWorkflows({
      workspaceId: 'ws-1',
      scope: 'archived',
      cursor: firstData.nextCursor,
    })
    expect(replayed.status).toBe(400)
  })

  it('rejects a cursor that cannot be decoded', async () => {
    const response = await getWorkflows({ workspaceId: 'ws-1', cursor: 'not-a-cursor' })
    expect(response.status).toBe(400)
  })

  /**
   * A cursor that decodes under the request's scope but carries keys that do
   * not fit the position sort (three keys: sortOrder, createdAt, id) is a
   * 400, not a 500: `resumeKeyset` throws an `OrchestrationError` for it,
   * and the route maps that to a 400 around the paged read, mirroring the
   * decode step. Minted with `writeSortedCursor` so the stamps are valid
   * and only the key count is wrong.
   */
  it('rejects a cursor whose keys do not fit the position sort', async () => {
    const scope = cursorScopeKey(cursorRoute(listWorkflowsContract), {
      workspaceId: 'ws-1',
      scope: undefined,
    })
    const cursor = writeSortedCursor([1], 'position', 'asc', scope)
    expect(cursor).toEqual(expect.any(String))

    const response = await getWorkflows({ workspaceId: 'ws-1', cursor: cursor ?? '' })
    expect(response.status).toBe(400)
  })

  it('rejects limit values outside 1-100', async () => {
    for (const limit of ['0', '101', '2.5']) {
      const response = await getWorkflows({ workspaceId: 'ws-1', limit })
      expect(response.status).toBe(400)
    }
  })
})
