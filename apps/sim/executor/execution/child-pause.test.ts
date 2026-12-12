import { createSessionPrincipal } from '@sim/testing/factories/principal.factory'
import { describe, expect, it } from 'vitest'
import { Executor } from '@/executor'
import { BlockType } from '@/executor/constants'
import { hasExecutionResult } from '@/executor/utils/errors'
import type { SerializedBlock, SerializedWorkflow } from '@/serializer/types'

/**
 * A called workflow (Workflow block or custom block) runs with `isChildExecution`, and its pause
 * is never saved. These run the real engine and block handlers over a child graph
 * `Start → <pausing block> → After` and check the child fails at the pausing block instead of
 * returning a paused run the caller reads as finished.
 */
function block(id: string, type: string, params: Record<string, unknown> = {}): SerializedBlock {
  return {
    id,
    metadata: {
      id: type,
      name: id,
      ...(type === BlockType.START_TRIGGER ? { category: 'triggers' } : {}),
    },
    position: { x: 0, y: 0 },
    config: { tool: type, params },
    inputs: {},
    outputs: {},
    enabled: true,
  }
}

function childGraph(pausing: SerializedBlock, { errorPath = false } = {}): SerializedWorkflow {
  return {
    version: '1.0',
    blocks: [
      block('Start', BlockType.START_TRIGGER, { inputFormat: [] }),
      pausing,
      block('After', BlockType.WAIT, { timeValue: '0.01', timeUnit: 'seconds' }),
      block('Recover', BlockType.WAIT, { timeValue: '0.01', timeUnit: 'seconds' }),
    ],
    connections: [
      { source: 'Start', target: pausing.id },
      { source: pausing.id, target: 'After' },
      ...(errorPath ? [{ source: pausing.id, target: 'Recover', sourceHandle: 'error' }] : []),
    ],
    loops: {},
    parallels: {},
  }
}

async function runAsChild(workflow: SerializedWorkflow) {
  const executor = new Executor({
    workflow,
    contextExtensions: {
      isChildExecution: true,
      executionId: 'child-execution',
      workspaceId: 'workspace-1',
      principal: createSessionPrincipal(),
    },
  })
  return executor.execute('child-workflow').then(
    (result) => ({ result, error: undefined }),
    (error: unknown) => ({
      result: hasExecutionResult(error) ? error.executionResult : undefined,
      error,
    })
  )
}

const REFUSAL = "Approvals and async waits aren't supported inside a called workflow yet."

describe('a pause inside a called workflow', () => {
  it('fails at an async Wait and never runs the next block, while an inline Wait still runs', async () => {
    const { result, error } = await runAsChild(
      childGraph(
        block('Wait 30 days', BlockType.WAIT, {
          async: true,
          timeValue: '30',
          timeUnitLong: 'days',
        })
      )
    )

    expect(result?.status).not.toBe('paused')
    expect(String((error as Error | undefined)?.message)).toContain(`Wait 30 days: ${REFUSAL}`)
    expect(result?.logs?.some((log) => log.blockId === 'After')).toBe(false)

    const inline = await runAsChild(
      childGraph(block('Short wait', BlockType.WAIT, { timeValue: '0.01', timeUnit: 'seconds' }))
    )
    expect(inline.error).toBeUndefined()
    expect(inline.result?.success).toBe(true)
    expect(inline.result?.logs?.some((log) => log.blockId === 'After')).toBe(true)
  })

  it('fails at a Human in the Loop block and never runs the next block', async () => {
    const { result, error } = await runAsChild(
      childGraph(block('Approve', BlockType.HUMAN_IN_THE_LOOP, { operation: 'human' }))
    )

    expect(result?.status).not.toBe('paused')
    expect(String((error as Error | undefined)?.message)).toContain(`Approve: ${REFUSAL}`)
    expect(result?.logs?.some((log) => log.blockId === 'After')).toBe(false)
  })

  it('fails even when the pausing block has an error path, so the child cannot finish', async () => {
    const { result, error } = await runAsChild(
      childGraph(block('Approve', BlockType.HUMAN_IN_THE_LOOP, { operation: 'human' }), {
        errorPath: true,
      })
    )

    expect(result?.status).not.toBe('paused')
    expect(String((error as Error | undefined)?.message)).toContain(`Approve: ${REFUSAL}`)
    expect(result?.logs?.some((log) => log.blockId === 'Recover')).toBe(false)
  })
})
