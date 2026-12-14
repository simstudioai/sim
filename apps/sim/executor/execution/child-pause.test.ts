import { createSessionPrincipal } from '@sim/testing/factories/principal.factory'
import {
  createSerializedBlock,
  createSerializedWorkflow,
} from '@sim/testing/factories/serialized-block.factory'
import { getErrorMessage } from '@sim/utils/errors'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Executor } from '@/executor'
import { BlockType, EDGE } from '@/executor/constants'
import { hasExecutionResult } from '@/executor/utils/errors'

const INLINE_WAIT = { timeValue: '5', timeUnit: 'seconds' }
const REFUSAL = "Approvals and async waits aren't supported inside a called workflow yet."

/**
 * Runs `Start → Pause → After`, with `Pause`'s error port wired to `Recover`, through the real
 * engine and handlers the way a Workflow block runs its child.
 */
async function runAsChild(type: string, params: Record<string, unknown>) {
  const executor = new Executor({
    workflow: createSerializedWorkflow(
      [
        createSerializedBlock({ id: 'Start', name: 'Start', type: BlockType.STARTER }),
        createSerializedBlock({ id: 'Pause', name: 'Pause', type, params }),
        createSerializedBlock({ id: 'After', type: BlockType.WAIT, params: INLINE_WAIT }),
        createSerializedBlock({ id: 'Recover', type: BlockType.WAIT, params: INLINE_WAIT }),
      ],
      [
        { source: 'Start', target: 'Pause' },
        { source: 'Pause', target: 'After' },
        { source: 'Pause', target: 'Recover', sourceHandle: EDGE.ERROR },
      ]
    ),
    contextExtensions: {
      isChildExecution: true,
      executionId: 'child-execution',
      workspaceId: 'workspace-1',
      principal: createSessionPrincipal(),
    },
  })
  const run = executor.execute('child-workflow').then(
    (result) => ({ result, error: undefined }),
    (error: unknown) => ({
      result: hasExecutionResult(error) ? error.executionResult : undefined,
      error,
    })
  )
  await vi.runAllTimersAsync()
  const { result, error } = await run
  return { result, error, ran: result?.logs?.map((log) => log.blockId) }
}

describe('a pause inside a called workflow', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it.each([
    ['Human in the Loop', BlockType.HUMAN_IN_THE_LOOP, { operation: 'human' }],
    ['async Wait', BlockType.WAIT, { async: true, timeValue: '30', timeUnitLong: 'days' }],
  ])(
    'fails the run at the %s block, running neither its next block nor its error path',
    async (_name, type, params) => {
      const { result, error, ran } = await runAsChild(type, params)

      expect(result?.status).not.toBe('paused')
      expect(getErrorMessage(error)).toBe(
        `Pause: ${REFUSAL} Move this block into the parent workflow.`
      )
      expect(ran).toEqual(['Start', 'Pause'])
    }
  )

  it('still runs an inline Wait', async () => {
    const { result, ran } = await runAsChild(BlockType.WAIT, INLINE_WAIT)

    expect(result?.success).toBe(true)
    expect(ran).toEqual(['Start', 'Pause', 'After'])
  })
})
