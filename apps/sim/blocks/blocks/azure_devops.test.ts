import { describe, expect, it } from 'vitest'
import { AzureDevOpsBlock } from '@/blocks/blocks/azure_devops'
import type { BlockToolParamsContext } from '@/blocks/types'

/** The block's `tools.config.params` mapper; `context` is set on a tool call, absent on the canvas. */
const buildParams = (
  inputs: Record<string, unknown>,
  context?: BlockToolParamsContext
): Record<string, unknown> => AzureDevOpsBlock.tools.config?.params?.(inputs, context) ?? {}

/**
 * On an agent call the model supplies `continuationToken`/`top`/`iterationPath`/`format` under the
 * tool's own names; the per-operation fields (`pipelinesContinuationToken`, `queryTop`, …) are never
 * rendered in the agent tool input. A tool call carries the operation only in `context`, and the
 * handler forwards `{ ...inputs, ...mapped }`.
 */
describe('AzureDevOpsBlock agent tool calls', () => {
  const agentCall = (operation: string, args: Record<string, unknown>): Record<string, unknown> => {
    const inputs = { ...args, organization: 'org', project: 'proj' }
    return { ...inputs, ...buildParams(inputs, { operation }) }
  }

  it.each(['azure_devops_create_work_item', 'azure_devops_update_work_item'])(
    'keeps a model zero for remainingWork, completedWork and effort on %s',
    (operation) => {
      const mapped = agentCall(operation, {
        workItemId: 5,
        workItemType: 'Task',
        title: 't',
        remainingWork: 0,
        completedWork: 0,
        effort: 0,
      })
      expect([mapped.remainingWork, mapped.completedWork, mapped.effort]).toEqual([0, 0, 0])
    }
  )

  it('expands a bare model start date on azure_devops_create_work_item', () => {
    const mapped = agentCall('azure_devops_create_work_item', {
      workItemType: 'Epic',
      title: 't',
      startDate: '2026-01-15',
    })
    expect(mapped.startDate).toBe('2026-01-15T00:00:00Z')
  })

  it('drops a List Builds token left over on the canvas under list pipelines', () => {
    const inputs = { operation: 'azure_devops_list_pipelines', continuationToken: 'stale' }
    expect({ ...inputs, ...buildParams(inputs) }.continuationToken).toBeUndefined()
  })

  it('drops a Create Work Item iteration path left over on the canvas under update', () => {
    const inputs = {
      operation: 'azure_devops_update_work_item',
      workItemId: 1,
      iterationPath: 'stale',
    }
    expect({ ...inputs, ...buildParams(inputs) }.iterationPath).toBeUndefined()
  })
})
