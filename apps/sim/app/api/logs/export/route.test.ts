import { workflowExecutionLogs } from '@sim/db/schema'
import { auditMock, auditMockFns } from '@sim/testing/mocks/audit.mock'
import { authMockFns } from '@sim/testing/mocks/auth.mock'
import { dbChainMockFns, queueTableRows, resetDbChainMock } from '@sim/testing/mocks/database.mock'
import {
  permissionGroupScopeMock,
  permissionGroupScopeMockFns,
} from '@sim/testing/mocks/permission-group-scope.mock'
import { createMockRequest } from '@sim/testing/mocks/request.mock'
import { traceStoreMock, traceStoreMockFns } from '@sim/testing/mocks/trace-store.mock'
import { workspaceAuthzMock, workspaceAuthzMockFns } from '@sim/testing/mocks/workspace-authz.mock'
import {
  createMockWorkspaceApplicationContext,
  workspaceContextMock,
  workspaceContextMockFns,
} from '@sim/testing/mocks/workspace-context.mock'
import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from 'vitest'

const { mockExpandFolderIdsWithDescendants, mockMapWithConcurrency } = vi.hoisted(() => ({
  mockExpandFolderIdsWithDescendants: vi.fn(),
  mockMapWithConcurrency: vi.fn(),
}))

vi.mock('@sim/audit', () => auditMock)
vi.mock('@/lib/permission-groups/config-scope.server', () => permissionGroupScopeMock)

vi.mock('@sim/platform-authz/workspace', () => workspaceAuthzMock)
vi.mock('@/lib/workspaces/application/context', () => workspaceContextMock)

vi.mock('@/lib/logs/folder-expansion', () => ({
  expandFolderIdsWithDescendants: mockExpandFolderIdsWithDescendants,
}))

vi.mock('@/lib/logs/execution/trace-store', () => traceStoreMock)

vi.mock('@/lib/core/utils/concurrency', () => ({
  MATERIALIZE_CONCURRENCY: 20,
}))

vi.mock('@sim/utils/concurrency', () => ({
  mapWithConcurrency: mockMapWithConcurrency,
}))

import { toCsvRow } from '@/lib/core/utils/csv'
import { capabilityRefusal } from '@/lib/permission-groups/capabilities'
import { GET } from '@/app/api/logs/export/route'

const { mockMaterializeExecutionDataForDisplay } = traceStoreMockFns

const mockGetSession = authMockFns.mockGetSession
const mockResolvePermission = workspaceAuthzMockFns.mockResolveEffectiveWorkspacePermission
const mockGetUserPermissionConfig = permissionGroupScopeMockFns.mockResolvePermissionGroupConfig
const STARTED_AT = new Date('2026-08-23T12:00:00.000Z')

function makeRequest() {
  return createMockRequest({ url: 'http://localhost:3000/api/logs/export?workspaceId=workspace-1' })
}

function logRow(index: number, overrides: Record<string, unknown> = {}) {
  const startedAt = new Date(STARTED_AT.getTime() - index * 1000)
  return {
    id: `log-${index.toString().padStart(4, '0')}`,
    workflowId: 'workflow-1',
    executionId: `execution-${index}`,
    level: 'info',
    trigger: 'manual',
    startedAt,
    startedAtCursor: startedAt.toISOString(),
    endedAt: new Date(STARTED_AT.getTime() - index * 1000 + 500),
    totalDurationMs: 500,
    costTotal: '0.01',
    executionData: { message: `message-${index}` },
    workflowName: 'Workflow',
    ...overrides,
  }
}

function flattenConditions(condition: unknown): Array<Record<string, unknown>> {
  if (!condition || typeof condition !== 'object') return []
  const node = condition as Record<string, unknown>
  if (Array.isArray(node.conditions)) {
    return node.conditions.flatMap(flattenConditions)
  }
  return [node]
}

describe('GET /api/logs/export', () => {
  /**
   * Every read advances past the export's CPU slice, so each piece of a row ends its slice. One
   * clock for the whole file, never moving backwards, keeps the process-wide slice deadline it
   * sets meaningful for every later test.
   */
  let fakeClockMs = 0
  let clock: MockInstance<() => number> | undefined

  beforeEach(() => {
    fakeClockMs = Math.max(fakeClockMs, performance.now())
    clock = vi.spyOn(performance, 'now').mockImplementation(() => {
      fakeClockMs += 20
      return fakeClockMs
    })
    resetDbChainMock()
    mockGetSession.mockResolvedValue({ user: { id: 'user-1' }, session: { id: 'session-1' } })
    mockResolvePermission.mockResolvedValue('read')
    workspaceContextMockFns.mockLoadWorkspaceApplicationContext.mockResolvedValue(
      createMockWorkspaceApplicationContext({ workspaceOrganizationId: 'org-1' })
    )
    mockGetUserPermissionConfig.mockResolvedValue(null)
    mockExpandFolderIdsWithDescendants.mockImplementation(
      async (_workspaceId: string, folderIds: string | undefined) => folderIds
    )
    mockMaterializeExecutionDataForDisplay.mockImplementation(
      async (executionData: Record<string, unknown> | null | undefined) => executionData ?? {}
    )
    mockMapWithConcurrency.mockImplementation(
      async (
        items: unknown[],
        _limit: number,
        mapper: (item: unknown, index: number) => Promise<unknown>
      ) => Promise.all(items.map(mapper))
    )
  })

  afterEach(() => {
    clock?.mockRestore()
  })

  it('audits the filters used but not the search text, which can quote run content', async () => {
    const request = createMockRequest({
      url: 'http://localhost:3000/api/logs/export?workspaceId=workspace-1&level=error&search=patient-name',
    })
    await (await GET(request)).text()

    expect(auditMockFns.mockRecordAudit).toHaveBeenCalledOnce()
    const [entry] = auditMockFns.mockRecordAudit.mock.calls[0]
    expect(entry).toMatchObject({
      action: 'workflow.run_logs_exported',
      metadata: { filters: { level: 'error' }, searched: true },
    })
    expect(JSON.stringify(entry.metadata)).not.toContain('patient-name')
  })

  it('refuses a caller with no access to the workspace instead of streaming an empty CSV', async () => {
    mockResolvePermission.mockResolvedValue(null)

    const response = await GET(makeRequest())

    expect(response.status).toBe(403)
    expect(response.headers.get('content-type')).not.toContain('text/csv')
    expect(dbChainMockFns.from).not.toHaveBeenCalledWith(workflowExecutionLogs)
    expect(mockMaterializeExecutionDataForDisplay).not.toHaveBeenCalled()
  })

  it('materializes bounded chunks while preserving CSV row order', async () => {
    queueTableRows(
      workflowExecutionLogs,
      Array.from({ length: 45 }, (_, index) => logRow(index))
    )

    const response = await GET(makeRequest())
    const lines = (await response.text()).trimEnd().split('\n')

    expect(response.status).toBe(200)
    expect(mockMapWithConcurrency.mock.calls.map(([items]) => items.length)).toEqual([20, 20, 5])
    expect(lines).toHaveLength(46)
    expect(lines[1]).toContain('execution-0')
    expect(lines.at(-1)).toContain('execution-44')
  })

  it('resumes full pages by startedAt and id without using OFFSET', async () => {
    const firstPage = Array.from({ length: 100 }, (_, index) => logRow(index))
    firstPage[99] = logRow(99, { startedAtCursor: '2026-08-23 11:58:21.000123' })
    const last = firstPage.at(-1)!
    const secondPage = [
      logRow(100, {
        id: 'log-0000-second',
        startedAt: last.startedAt,
        startedAtCursor: '2026-08-23 11:58:21.000122',
      }),
    ]
    queueTableRows(workflowExecutionLogs, firstPage)
    queueTableRows(workflowExecutionLogs, secondPage)

    const response = await GET(makeRequest())
    const lines = (await response.text()).trimEnd().split('\n')

    expect(lines).toHaveLength(102)
    expect(dbChainMockFns.offset).not.toHaveBeenCalled()
    expect(dbChainMockFns.where).toHaveBeenCalledTimes(2)
    expect(dbChainMockFns.orderBy).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        type: 'desc',
        column: workflowExecutionLogs.startedAt,
      }),
      expect.objectContaining({
        type: 'desc',
        column: workflowExecutionLogs.id,
      })
    )

    const cursorConditions = flattenConditions(dbChainMockFns.where.mock.calls[1][0])
    const timestampConditions = cursorConditions.filter(
      (condition) => condition.left === workflowExecutionLogs.startedAt
    )
    expect(timestampConditions.map((condition) => condition.type)).toEqual(['lt', 'eq'])
    for (const condition of timestampConditions) {
      expect(condition.right).not.toBeInstanceOf(Date)
      expect(condition.right).toEqual(
        expect.objectContaining({ values: expect.arrayContaining([last.startedAtCursor]) })
      )
    }
    expect(cursorConditions).toContainEqual(
      expect.objectContaining({
        type: 'lt',
        left: workflowExecutionLogs.id,
        right: last.id,
      })
    )
  })

  it('does not load the next database page until the current row is consumed', async () => {
    queueTableRows(
      workflowExecutionLogs,
      Array.from({ length: 100 }, (_, index) => logRow(index))
    )
    queueTableRows(workflowExecutionLogs, [logRow(1)])

    const response = await GET(makeRequest())
    const reader = response.body!.getReader()

    await reader.read()
    expect(dbChainMockFns.where).not.toHaveBeenCalled()

    await reader.read()
    expect(dbChainMockFns.where).toHaveBeenCalledTimes(1)

    await reader.cancel()
    expect(dbChainMockFns.where).toHaveBeenCalledTimes(1)
  })

  it('stops a pending pull cleanly when the reader cancels', async () => {
    queueTableRows(workflowExecutionLogs, [logRow(0)])
    let resolveMaterialization: ((value: unknown[]) => void) | undefined
    mockMapWithConcurrency.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveMaterialization = resolve
        })
    )

    const response = await GET(makeRequest())
    const reader = response.body!.getReader()
    await reader.read()

    const pendingRead = reader.read()
    await vi.waitFor(() => expect(mockMapWithConcurrency).toHaveBeenCalledTimes(1))
    const cancellation = reader.cancel()
    resolveMaterialization?.([{ message: 'message-0' }])

    await expect(Promise.all([pendingRead, cancellation])).resolves.toBeDefined()
  })

  it('streams one large trace row in pieces with event-loop turns between them', async () => {
    const content = 'say "hi", then wait\n'.repeat(100_000)
    const traceSpans = [
      { id: 'root', name: 'Workflow Execution', children: [{ output: { content } }] },
    ]
    queueTableRows(workflowExecutionLogs, [
      logRow(0, { executionData: { message: 'm', traceSpans } }),
    ])

    const response = await GET(makeRequest(), undefined)
    if (!response.body) throw new Error('expected a streamed export body')
    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    const header = decoder.decode((await reader.read()).value)

    let turns = 0
    let streaming = true
    const tick = () => {
      if (!streaming) return
      turns += 1
      setImmediate(tick)
    }
    setImmediate(tick)
    const turnsAtEachRowChunk: number[] = []
    let row = ''
    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        row += decoder.decode(value, { stream: true })
        turnsAtEachRowChunk.push(turns)
      }
    } finally {
      streaming = false
    }
    const turnsBetweenRowChunks = turnsAtEachRowChunk
      .slice(1)
      .map((turnsAtChunk, index) => turnsAtChunk - turnsAtEachRowChunk[index])

    expect(header).toMatch(/^startedAt,.*\n$/)
    expect(turnsAtEachRowChunk.length).toBeGreaterThan(1)
    expect(turnsBetweenRowChunks.some((delta) => delta > 0)).toBe(true)
    expect(row).toBe(
      `${toCsvRow([
        logRow(0).startedAt.toISOString(),
        'info',
        'Workflow',
        'manual',
        '500',
        '0.01',
        'workflow-1',
        'execution-0',
        'm',
        JSON.stringify(traceSpans),
      ])}\n`
    )
  })

  it('blanks the cost column and span spend when the group withholds cost', async () => {
    mockGetUserPermissionConfig.mockResolvedValue({ hideCostInfo: true })
    queueTableRows(workflowExecutionLogs, [
      logRow(0, {
        executionData: {
          message: 'message-0',
          traceSpans: [{ id: 'span-1', name: 'Agent', type: 'agent', cost: { total: 0.01 } }],
        },
      }),
    ])

    const response = await GET(makeRequest())
    const lines = (await response.text()).trimEnd().split('\n')

    expect(lines[0]).toContain('costTotal')
    expect(lines[1].split(',')[5]).toBe('')
    expect(lines[1]).toContain('span-1')
    expect(lines[1]).not.toContain('0.01')
  })

  it('refuses the download when the group withholds log export', async () => {
    mockGetUserPermissionConfig.mockResolvedValue({ disableLogExport: true })
    queueTableRows(workflowExecutionLogs, [logRow(0)])

    const response = await GET(makeRequest())

    expect(response.status).toBe(403)
    await expect(response.json()).resolves.toEqual({
      error: capabilityRefusal('logs.export'),
    })
    expect(dbChainMockFns.where).not.toHaveBeenCalled()
  })

  /**
   * The decision, pinned: `logs.export` has no admin exemption, so a workspace
   * admin in a group that withholds the export is refused like anyone else.
   */
  it('refuses the download to a workspace admin whose group withholds it', async () => {
    mockResolvePermission.mockResolvedValue('admin')
    mockGetUserPermissionConfig.mockResolvedValue({ disableLogExport: true })
    queueTableRows(workflowExecutionLogs, [logRow(0)])

    const response = await GET(makeRequest())

    expect(response.status).toBe(403)
    expect(dbChainMockFns.where).not.toHaveBeenCalled()
  })

  it('refuses a cost-filtered export when the group withholds spend', async () => {
    mockGetUserPermissionConfig.mockResolvedValue({ hideCostInfo: true })
    queueTableRows(workflowExecutionLogs, [logRow(0)])

    const response = await GET(
      createMockRequest(
        'GET',
        undefined,
        {},
        'http://localhost:3000/api/logs/export?workspaceId=workspace-1&costOperator=%3E&costValue=0.5'
      )
    )

    expect(response.status).toBe(403)
    await expect(response.json()).resolves.toEqual({ error: capabilityRefusal('logs.cost') })
    expect(dbChainMockFns.where).not.toHaveBeenCalled()
  })
})
