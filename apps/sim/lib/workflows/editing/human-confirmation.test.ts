import type { BlockState, WorkflowState } from '@sim/workflow-types/workflow'
import { describe, expect, it, vi } from 'vitest'
import { takeBackHumanConfirmations } from '@/lib/workflows/editing/human-confirmation'

vi.unmock('@/blocks/registry')
vi.unmock('@/tools/metadata')

type Blocks = Record<string, BlockState>
type Edges = WorkflowState['edges']

function block(
  id: string,
  type: string,
  values: Record<string, unknown>,
  attributes: Partial<BlockState> = {}
): Blocks {
  const subBlocks = Object.fromEntries(
    Object.entries(values).map(([key, value]) => [key, { id: key, type: 'short-input', value }])
  )
  const state = { id, type, name: id, position: { x: 0, y: 0 }, outputs: {}, enabled: true }
  // double-cast-allowed: stored values (a switch's boolean, a tool list) are wider than `SubBlockState.value` declares.
  return { [id]: { ...state, subBlocks, ...attributes } as unknown as BlockState }
}

const wipe = (confirmAction: unknown, managedDeviceId = 'device-1') =>
  block('b1', 'intune', { operation: 'intune_wipe_device', managedDeviceId, confirmAction })

const wipeTool = (params: Record<string, unknown> = {}, rest: Record<string, unknown> = {}) => ({
  type: 'intune',
  operation: 'intune_wipe_device',
  params: { managedDeviceId: 'device-1', confirmAction: 'true', ...params },
  ...rest,
})

const agent = (tools: unknown, attributes?: Partial<BlockState>) =>
  block('a1', 'agent', { tools }, attributes)

/** What a write from `base` to `target` gave and had cleared, and what of it stays confirmed. */
function judge(
  base: Blocks,
  target: Blocks,
  baseEdges: Edges = [],
  targetEdges = baseEdges,
  variables?: { base: Record<string, unknown>; target?: Record<string, unknown> }
) {
  const { blocks, given, cleared } = takeBackHumanConfirmations(
    { blocks: base, edges: baseEdges, variables: variables?.base },
    { blocks: target, edges: targetEdges, variables: variables?.target }
  )
  return {
    given: given.length,
    cleared: cleared.length,
    confirmed:
      JSON.stringify(blocks).match(/"confirmAction":("true"|\{[^}]*"value":true)/g)?.length ?? 0,
  }
}

const lookup = (deviceId: string) => block('lookup', 'function', { code: `return '${deviceId}'` })
const prompt = (systemPrompt: string) => block('pick', 'agent', { systemPrompt })
const fed = (feeder: Blocks) => ({ ...feeder, ...wipe(true, '<lookup.result>') })

const KEPT = { given: 0, cleared: 0, confirmed: 1 }
const GIVEN = { given: 1, cleared: 0, confirmed: 0 }
const CLEARED = { given: 0, cleared: 1, confirmed: 0 }

describe('takeBackHumanConfirmations', () => {
  it.each<[string, Blocks, Blocks]>([
    ['a block the write adds', {}, wipe(true)],
    ['a reference standing in for it', wipe(false), wipe('<start.confirm>')],
    [
      'an operation that does not read it yet',
      block('b1', 'intune', { operation: 'intune_sync_device' }),
      block('b1', 'intune', { operation: 'intune_sync_device', confirmAction: true }),
    ],
    ['a tool entry', agent([wipeTool({ confirmAction: undefined })]), agent([wipeTool()])],
    ['a JSON-encoded tool list', agent([]), agent(JSON.stringify([wipeTool()]))],
  ])('takes back a confirmation Copilot gives on %s', (_case, base, target) => {
    expect(judge(base, target)).toEqual(GIVEN)
  })

  it.each<[string, Blocks, Blocks]>([
    ['the target', wipe(true), wipe(true, 'device-2')],
    [
      'the operation',
      block('b1', 'intune', { operation: 'intune_reboot_device', confirmAction: true }),
      block('b1', 'intune', { operation: 'intune_wipe_device', confirmAction: true }),
    ],
    [
      'which member of a basic/advanced pair is active',
      wipe(true),
      { b1: { ...wipe(true).b1, data: { canonicalModes: { oauthCredential: 'advanced' } } } },
    ],
    ['its container', wipe(true), { b1: { ...wipe(true).b1, data: { parentId: 'loop-1' } } }],
    [
      "whether a tool entry's agent is enabled",
      agent([wipeTool()], { enabled: false }),
      agent([wipeTool()]),
    ],
    [
      "a tool entry's agent's container",
      agent([wipeTool()]),
      agent([wipeTool()], { data: { parentId: 'loop-1' } }),
    ],
    ['whether it is enabled', { b1: { ...wipe(true).b1, enabled: false } }, wipe(true)],
    ["a tool entry's target", agent([wipeTool()]), agent([wipeTool({ managedDeviceId: 'd2' })])],
    [
      "a tool entry's operation, through its params",
      agent([wipeTool({ operation: 'intune_reboot_device' }, { operation: undefined })]),
      agent([wipeTool({ operation: 'intune_wipe_device' }, { operation: undefined })]),
    ],
    [
      "a tool entry's usage control",
      agent([wipeTool({}, { usageControl: 'none' })]),
      agent([wipeTool({}, { usageControl: 'force' })]),
    ],
    [
      "a tool entry's active credential",
      agent([wipeTool()]),
      agent([wipeTool()], { data: { canonicalModes: { '0:oauthCredential': 'advanced' } } }),
    ],
    ['an earlier block that supplies its target', fed(lookup('device-1')), fed(lookup('device-2'))],
    [
      'an agent prompt elsewhere in the workflow',
      { ...prompt('Pick d1'), ...wipe(true) },
      { ...prompt('Pick d2'), ...wipe(true) },
    ],
    ['a block it does not read, by adding it', wipe(true), { ...wipe(true), ...lookup('d2') }],
    [
      'which block a reference names, by renaming it',
      fed(lookup('device-1')),
      { ...fed(lookup('device-1')), lookup: { ...lookup('device-1').lookup, name: 'other' } },
    ],
    [
      "a confirmed tool entry's neighbour",
      agent([wipeTool()]),
      agent([{ type: 'exa', params: {} }, wipeTool()]),
    ],
    [
      "a neighbouring custom tool's code",
      agent([{ type: 'custom-tool', code: 'return 1', params: {} }, wipeTool()]),
      agent([{ type: 'custom-tool', code: 'return 2', params: {} }, wipeTool()]),
    ],
    [
      'which tool entry holds it',
      agent([wipeTool(), wipeTool({ managedDeviceId: 'device-2', confirmAction: undefined })]),
      agent([wipeTool({ confirmAction: undefined }), wipeTool({ managedDeviceId: 'device-2' })]),
    ],
  ])("clears a person's confirmation when Copilot changes %s", (_case, base, target) => {
    expect(judge(base, target)).toEqual(CLEARED)
  })

  it.each<[string, Blocks, Blocks]>([
    ['untouched', wipe(true), wipe(true)],
    [
      'only moved on the canvas',
      wipe(true),
      { b1: { ...wipe(true).b1, position: { x: 9, y: 9 } } },
    ],
    [
      'when the write omits flags stored as off',
      { b1: { ...wipe(true).b1, advancedMode: false, triggerMode: false, errorEnabled: false } },
      wipe(true),
    ],
    [
      'on a tool entry only expanded in the editor',
      agent([wipeTool()]),
      agent([wipeTool({}, { isExpanded: true, usageControl: 'auto' })]),
    ],
  ])("keeps a person's confirmation %s", (_case, base, target) => {
    expect(judge(base, target)).toEqual(KEPT)
  })

  it('clears a confirmation when any edge changes, before or after its block', () => {
    const approved: Edges = [{ id: 'e1', source: 'gate', sourceHandle: 'if', target: 'b1' }]
    const always: Edges = [{ id: 'e1', source: 'start', target: 'b1' }]
    const followed: Edges = [...approved, { id: 'e2', source: 'b1', target: 'note' }]
    expect(judge(wipe(true), wipe(true), approved, always)).toEqual(CLEARED)
    expect(judge(wipe(true), wipe(true), approved, followed)).toEqual(CLEARED)
  })

  it('clears a confirmation when Copilot changes a workflow variable, and keeps it otherwise', () => {
    const device = (value: string) => ({ v1: { id: 'v1', name: 'device', type: 'plain', value } })
    const variables = (base: string, target: string) => ({
      base: device(base),
      target: device(target),
    })
    expect(judge(wipe(true), wipe(true), [], [], variables('d1', 'd2'))).toEqual(CLEARED)
    expect(judge(wipe(true), wipe(true), [], [], variables('d1', 'd1'))).toEqual(KEPT)
    expect(judge(wipe(true), wipe(true), [], [], { base: device('d1') })).toEqual(KEPT)
  })

  it('confirms neither of two copies of a confirmed tool entry', () => {
    expect(judge(agent([wipeTool()]), agent([wipeTool(), wipeTool()]))).toEqual({
      given: 1,
      cleared: 1,
      confirmed: 0,
    })
  })

  it('lets Copilot unconfirm, and changes neither graph it is given', () => {
    expect(judge(wipe(true), wipe(false))).toEqual({ given: 0, cleared: 0, confirmed: 0 })

    const target = { ...wipe(true), ...agent([wipeTool()]) }
    const before = structuredClone(target)
    takeBackHumanConfirmations({ blocks: {}, edges: [] }, { blocks: target, edges: [] })
    expect(target).toEqual(before)
  })
})
