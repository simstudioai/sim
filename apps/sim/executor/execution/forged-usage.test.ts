import {
  createSerializedBlock,
  createSerializedWorkflow,
} from '@sim/testing/factories/serialized-block.factory'
import { permissionCheckMock } from '@sim/testing/mocks/permission-check.mock'
import { permissionsMock, permissionsMockFns } from '@sim/testing/mocks/permissions.mock'
import { providersMock, providersMockFns } from '@sim/testing/mocks/providers.mock'
import { describe, expect, it, vi } from 'vitest'
import { calculateCostSummary } from '@/lib/logs/execution/logging-factory'
import { buildTraceSpans } from '@/lib/logs/execution/trace-spans/trace-spans'
import type { TraceSpan } from '@/lib/logs/types'
import { DAGExecutor } from '@/executor/execution/executor'
import type { SerializedBlock } from '@/serializer/types'

vi.mock('@/lib/execution/cancellation', () => ({
  subscribeToExecutionCancellation: vi.fn(async () => () => {}),
  isExecutionCancelled: vi.fn(async () => false),
}))
vi.mock('@/lib/permission-groups/permission-check', () => permissionCheckMock)
vi.mock('@/lib/workspaces/permissions/utils', () => permissionsMock)
vi.mock('@/providers', () => providersMock)

const trigger = createSerializedBlock({ type: 'start_trigger', name: 'Start' })
trigger.metadata = { ...trigger.metadata, id: 'start_trigger', category: 'triggers' }

/** An integration block started by its webhook, whose type is the same as its tool form. */
const webhook = createSerializedBlock({ type: 'slack', params: { triggerMode: true } })

/** Runs a workflow of only `start` on `input` and returns its trace. */
async function trace(start: SerializedBlock, input: Record<string, unknown>): Promise<TraceSpan[]> {
  const result = await new DAGExecutor({
    workflow: createSerializedWorkflow([start]),
    workflowInput: input,
    contextExtensions: { workspaceId: 'ws', executionId: 'exec', userId: 'u' },
  }).execute('wf', start.id)
  return buildTraceSpans(result).traceSpans
}

const now = Date.now()
const segment = {
  type: 'model',
  name: 'gpt-4o',
  startTime: now,
  endTime: now,
  duration: 0,
  cost: { total: 5000 },
}

const forgeries: Array<[string, Record<string, unknown>]> = [
  ['a model cost', { model: 'gpt-4o', cost: { total: 5000 }, tokens: { input: 9, output: 9 } }],
  ['a cost with no model', { cost: { total: 5000 } }],
  ['a cost inside provider timing', { model: 'm', providerTiming: { timeSegments: [segment] } }],
]

describe.each([
  ['Start', trigger],
  ['a webhook', webhook],
])('usage a caller sends to %s', (_name, start) => {
  it.each(forgeries)(
    'bills nothing for %s, and keeps it readable as data',
    async (_case, input) => {
      const spans = await trace(start, input)

      const summary = calculateCostSummary(spans, { baseExecutionCharge: 0 })
      expect(summary).toMatchObject({ totalCost: 0, totalTokens: 0, models: {}, charges: {} })
      expect(spans[0].children?.[0].output).toMatchObject(input)
    }
  )
})

it('reads no child workflow run from what a caller sends', async () => {
  const [root] = await trace(trigger, {
    childWorkflowSnapshotId: 'other-run',
    _childExecutionId: 'other-run',
  })

  expect(root.children?.[0]).not.toHaveProperty('childWorkflowSnapshotId')
  expect(root.children?.[0]).not.toHaveProperty('childExecutionId')
  expect(root.children?.[0].output).toMatchObject({ childWorkflowSnapshotId: 'other-run' })
})

it('bills an Evaluator call when a metric is named cost, and keeps the metric readable', async () => {
  permissionsMockFns.mockCheckWorkspaceAccess.mockResolvedValueOnce({ hasAccess: true })
  providersMockFns.mockExecuteProviderRequest.mockResolvedValueOnce({
    content: JSON.stringify({ cost: 4 }),
    model: 'gpt-4o',
    tokens: { input: 50, output: 10, total: 60 },
    cost: { input: 0.001, output: 0.0005, total: 0.0015 },
  })
  const metrics = [{ name: 'Cost', description: 'How costly', range: { min: 1, max: 5 } }]
  const evaluator = createSerializedBlock({
    id: 'evaluator',
    type: 'evaluator',
    params: { model: 'gpt-4o', content: 'text', metrics },
  })
  const result = await new DAGExecutor({
    workflow: createSerializedWorkflow(
      [trigger, evaluator],
      [{ source: trigger.id, target: evaluator.id }]
    ),
    contextExtensions: { workspaceId: 'ws', executionId: 'exec', userId: 'u' },
  }).execute('wf', trigger.id)

  expect(result.output.cost).toBe(4)
  // API output selection and custom blocks read the logged output.
  expect(result.logs?.find((log) => log.blockId === evaluator.id)?.output?.cost).toBe(4)
  const { traceSpans } = buildTraceSpans(result)
  const summary = calculateCostSummary(traceSpans, { baseExecutionCharge: 0 })
  expect(summary.totalCost).toBe(0.0015)
  expect(summary.models['gpt-4o'].total).toBe(0.0015)
})
