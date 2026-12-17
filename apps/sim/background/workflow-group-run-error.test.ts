import { dbChainMockFns, resetDbChainMock } from '@sim/testing'
import { billingAttributionMock } from '@sim/testing/mocks/billing-attribution.mock'
import { billingUsageGateCacheMock } from '@sim/testing/mocks/billing-usage-gate-cache.mock'
import {
  executeWorkflowMock,
  executeWorkflowMockFns,
} from '@sim/testing/mocks/execute-workflow.mock'
import {
  executionPreprocessingMock,
  executionPreprocessingMockFns,
} from '@sim/testing/mocks/execution-preprocessing.mock'
import { tableEventsMock } from '@sim/testing/mocks/table-events.mock'
import { tableRowsSecretProvenanceMock } from '@sim/testing/mocks/table-rows-secret-provenance.mock'
import {
  tableRowsServiceMock,
  tableRowsServiceMockFns,
} from '@sim/testing/mocks/table-rows-service.mock'
import { tableServiceMock, tableServiceMockFns } from '@sim/testing/mocks/table-service.mock'
import {
  tableWorkflowColumnsMock,
  tableWorkflowColumnsMockFns,
} from '@sim/testing/mocks/table-workflow-columns.mock'
import {
  workflowsPersistenceUtilsMock,
  workflowsPersistenceUtilsMockFns,
} from '@sim/testing/mocks/workflows-persistence-utils.mock'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { RUN_FAILED_REASON } from '@/lib/core/async-jobs/readable-error'
import { EXECUTION_MEMORY_LIMIT_ERROR } from '@/lib/core/execution-limits/memory'
import type { RowExecutionMetadata } from '@/lib/table/types'
import { RUN_RESULT_NOT_SAVED_REASON } from '@/lib/table/workflow-cell-result'

const hoisted = vi.hoisted(() => ({
  writeWorkflowGroupState: vi.fn(),
  markWorkflowGroupPickedUp: vi.fn(),
  flattenWorkflowOutputs: vi.fn(),
}))

vi.mock('@/lib/table/service', () => tableServiceMock)
vi.mock('@/lib/table/rows/service', () => tableRowsServiceMock)
vi.mock('@/lib/table/rows/secret-provenance', () => tableRowsSecretProvenanceMock)
vi.mock('@/lib/table/workflow-columns', () => tableWorkflowColumnsMock)
vi.mock('@/lib/table/events', () => tableEventsMock)
/** The real progress writer; only the database writes are captured. */
vi.mock('@/lib/table/cell-write', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/table/cell-write')>()),
  writeWorkflowGroupState: hoisted.writeWorkflowGroupState,
  markWorkflowGroupPickedUp: hoisted.markWorkflowGroupPickedUp,
}))
vi.mock('@/lib/workflows/persistence/utils', () => workflowsPersistenceUtilsMock)
vi.mock('@/lib/workflows/executor/execute-workflow', () => executeWorkflowMock)
vi.mock('@/lib/workflows/blocks/flatten-outputs', () => ({
  flattenWorkflowOutputs: hoisted.flattenWorkflowOutputs,
}))
vi.mock('@/lib/execution/preprocessing', () => executionPreprocessingMock)
vi.mock('@/lib/billing/core/attribution', () => billingAttributionMock)
vi.mock('@/lib/billing/core/usage-gate-cache', () => billingUsageGateCacheMock)
/** Real pacing would sleep jittered backoff against the global db mock. */
vi.mock('@/lib/core/rate-limiter/rate-limiter', () => ({
  RateLimiter: class {
    checkRateLimitWithSubscription = vi.fn().mockResolvedValue({ allowed: true })
  },
}))

import { runRowCascadeLoop } from '@/background/workflow-column-execution'

/** A value the run resolved from a secret and wrote to its output. */
const SECRET = 'sk-live-resolved-secret'

const GROUP = {
  id: 'group-1',
  type: 'workflow',
  workflowId: 'workflow-1',
  outputs: [{ blockId: 'request', path: 'data', columnName: 'response' }],
  inputMappings: [],
}
const TABLE = {
  id: 'table-1',
  name: 'Table',
  workspaceId: 'workspace-1',
  schema: {
    columns: [{ id: 'response', name: 'Response', type: 'string', workflowGroupId: 'group-1' }],
    workflowGroups: [GROUP],
  },
}
const BILLING = {
  actorUserId: 'workflow-owner',
  workspaceId: 'workspace-1',
  organizationId: null,
  billedAccountUserId: 'workflow-owner',
  billingEntity: { type: 'user' as const, id: 'workflow-owner' },
  billingPeriod: { start: '2026-08-01T00:00:00.000Z', end: '2026-09-01T00:00:00.000Z' },
  payerSubscription: null,
}
const PAYLOAD = {
  tableId: 'table-1',
  tableName: 'Table',
  rowId: 'row-1',
  groupId: 'group-1',
  workflowId: 'workflow-1',
  workspaceId: 'workspace-1',
  executionId: 'execution-1',
  executionTimeoutMs: 10_000,
  triggeredByUserId: 'workflow-owner',
  capabilityGovernedUserId: null,
  billingAttribution: BILLING,
} as Parameters<typeof runRowCascadeLoop>[0]

/** Every execution state the cell wrote, in order: each one is stored and sent to the table. */
function writtenStates(): RowExecutionMetadata[] {
  return hoisted.writeWorkflowGroupState.mock.calls.map(([, payload]) => payload.executionState)
}

describe('a failed workflow cell run', () => {
  /** The cell resolves its collaborators with dynamic imports; warm them once. */
  beforeAll(async () => {
    await Promise.all([
      import('@/lib/table/cell-write'),
      import('@/lib/table/rows/service'),
      import('@/lib/table/service'),
      import('@/lib/table/workflow-cell-result'),
      import('@/lib/table/workflow-columns'),
      import('@/lib/workflows/executor/execute-workflow'),
      import('@/lib/workflows/persistence/utils'),
    ])
  }, 60_000)

  beforeEach(() => {
    resetDbChainMock()
    tableServiceMockFns.mockGetTableById.mockResolvedValue(TABLE)
    tableRowsServiceMockFns.mockGetRowById.mockResolvedValue({
      id: 'row-1',
      data: {},
      updatedAt: new Date('2026-08-01T00:00:00.000Z'),
      executions: {},
    })
    tableRowsServiceMockFns.mockGetRowSummaryById.mockResolvedValue({
      id: 'row-1',
      data: {},
      updatedAt: new Date('2026-08-01T00:00:00.000Z'),
    })
    tableWorkflowColumnsMockFns.mockBuildWorkflowGroupExecutionCorrelation.mockReturnValue(
      {} as never
    )
    tableWorkflowColumnsMockFns.mockPickNextEligibleGroupForRow.mockReturnValue(null)
    hoisted.writeWorkflowGroupState.mockResolvedValue('wrote')
    hoisted.markWorkflowGroupPickedUp.mockResolvedValue('wrote')
    hoisted.flattenWorkflowOutputs.mockReturnValue([{ blockId: 'request', path: 'data' }])
    workflowsPersistenceUtilsMockFns.mockLoadDeployedWorkflowState.mockResolvedValue({
      blocks: {
        start: { id: 'start', type: 'start_trigger', subBlocks: { inputFormat: { value: [] } } },
        request: { id: 'request', type: 'api', subBlocks: {} },
      },
      edges: [{ id: 'start-request', source: 'start', target: 'request' }],
      loops: {},
      parallels: {},
    })
    executionPreprocessingMockFns.mockPreprocessExecution.mockResolvedValue({
      success: true,
      actorUserId: 'workflow-owner',
      actorSubscription: null,
      billingAttribution: BILLING,
    })
    /** The workflow record read, and the workspace read that finds it not retired. */
    dbChainMockFns.limit.mockResolvedValue([
      { id: 'workflow-1', userId: 'workflow-owner', workspaceId: 'workspace-1', variables: {} },
    ])
  })

  it.each([
    {
      when: 'reading the row fails before the run starts',
      fail: () =>
        tableRowsServiceMockFns.mockGetRowSummaryById.mockRejectedValueOnce(
          new Error('Connection terminated unexpectedly')
        ),
      shows: 'Connection terminated unexpectedly',
    },
    {
      when: 'the deadline passes before the run starts',
      fail: (carrier: AbortController) =>
        tableRowsServiceMockFns.mockGetRowSummaryById.mockImplementationOnce(async () => {
          carrier.abort(new DOMException('timeout', 'AbortError'))
          throw new Error('This operation was aborted')
        }),
      shows: 'Execution timed out after 10 seconds',
    },
    {
      when: 'the run throws an error no block recorded',
      fail: () =>
        executeWorkflowMockFns.mockExecuteWorkflow.mockRejectedValueOnce(
          new Error(`Request to ${SECRET} failed`)
        ),
      shows: RUN_FAILED_REASON,
    },
    {
      when: 'the memory guard stops the run',
      fail: (carrier: AbortController) =>
        executeWorkflowMockFns.mockExecuteWorkflow.mockImplementationOnce(async () => {
          carrier.abort(new DOMException('memory_limit', 'AbortError'))
          throw new Error(`Request to ${SECRET} failed`)
        }),
      shows: EXECUTION_MEMORY_LIMIT_ERROR,
    },
    {
      when: 'saving the finished run fails with text that repeats its output',
      fail: () => {
        executeWorkflowMockFns.mockExecuteWorkflow.mockResolvedValueOnce({
          success: true,
          status: 'completed',
          output: {},
        })
        hoisted.writeWorkflowGroupState.mockRejectedValueOnce(
          new Error(`Failed query: params ${SECRET}`)
        )
      },
      shows: RUN_RESULT_NOT_SAVED_REASON,
    },
  ])(
    'shows "$shows" when $when',
    async ({ fail, shows }) => {
      const carrier = new AbortController()
      fail(carrier)

      await runRowCascadeLoop(PAYLOAD, carrier.signal)

      const states = writtenStates()
      expect(JSON.stringify(states.at(-1))).not.toContain(SECRET)
      expect(states.at(-1)).toMatchObject({ status: 'error', error: shows })
    },
    20_000
  )
})
