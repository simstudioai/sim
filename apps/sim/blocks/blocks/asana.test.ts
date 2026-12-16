import { describe, expect, it } from 'vitest'
import { AsanaBlock } from '@/blocks/blocks/asana'
import type { BlockToolParamsContext } from '@/blocks/types'

/** The block's `tools.config.params` mapper; `context` is set on a tool call, absent on the canvas. */
const buildParams = (
  inputs: Record<string, unknown>,
  context?: BlockToolParamsContext
): Record<string, unknown> => AsanaBlock.tools.config?.params?.(inputs, context) ?? {}

/**
 * On an agent call the model supplies args under the tool's own param names (`workspace`, `text`,
 * `taskGid`, array `projects`/`followers`), and the stored operation reaches the mapper only on
 * `context` (never in the args). The handler forwards `{ ...inputs, ...mapped }`.
 */
describe('AsanaBlock agent tool calls', () => {
  const agentCall = (operation: string, args: Record<string, unknown>): Record<string, unknown> => {
    return { ...args, ...buildParams(args, { operation }) }
  }

  it('keeps the model workspace, project, limit, and offset on get_task', () => {
    const mapped = agentCall('get_task', {
      workspace: '111',
      assignee: 'me',
      project: '222',
      limit: 10,
      offset: 'tok',
    })
    expect(mapped).toMatchObject({
      workspace: '111',
      assignee: 'me',
      project: '222',
      limit: 10,
      offset: 'tok',
    })
  })
})

describe('AsanaBlock canvas inputs', () => {
  it('drops a raw workspace left over from another operation under get_task', () => {
    const inputs = { operation: 'get_task', workspace: 'stale', getTasks_workspace: '111' }
    expect({ ...inputs, ...buildParams(inputs) }.workspace).toBe('111')
  })
})

describe('AsanaBlock canvas limits', () => {
  it('passes a numeric 0 limit through so validation can reject it', () => {
    expect(
      buildParams({ operation: 'get_task', workspace: 'ws-1', assignee: 'me', getTasks_limit: 0 })
    ).toMatchObject({ limit: 0 })
  })

  it('ignores a whitespace-only limit field so the model limit applies on a tool call', () => {
    expect(
      buildParams(
        { workspace: 'ws-1', assignee: 'me', getTasks_limit: '  ', limit: 25 },
        { operation: 'get_task' }
      )
    ).toMatchObject({ limit: 25 })
  })
})
