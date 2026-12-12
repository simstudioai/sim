/**
 * @vitest-environment node
 */
import type { BlockState } from '@sim/workflow-types/workflow'
import { describe, expect, it, vi } from 'vitest'
import {
  clearHumanConfirmationWrites,
  findHumanConfirmationWrites,
} from '@/lib/workflows/editing/human-confirmation'

vi.unmock('@/blocks/registry')
vi.unmock('@/tools/metadata')

function block(
  id: string,
  type: string,
  values: Record<string, unknown>
): Record<string, BlockState> {
  const subBlocks = Object.fromEntries(
    Object.entries(values).map(([key, value]) => [key, { id: key, type: 'short-input', value }])
  )
  // double-cast-allowed: stored values (a switch's boolean, a tool list) are wider than `SubBlockState.value` declares.
  return { [id]: { id, type, name: id, subBlocks } as unknown as BlockState }
}

const wipe = (confirmAction: unknown) =>
  block('b1', 'intune', {
    operation: 'intune_wipe_device',
    managedDeviceId: 'device-1',
    confirmAction,
  })

const agentWithWipeTool = (params: Record<string, unknown>) =>
  block('a1', 'agent', {
    tools: [{ type: 'intune', operation: 'intune_wipe_device', params }],
  })

describe('findHumanConfirmationWrites', () => {
  it('refuses a confirmation on a block the write adds', () => {
    expect(findHumanConfirmationWrites({}, wipe(true))).toEqual([
      expect.objectContaining({ blockId: 'b1', field: 'confirmAction', value: true }),
    ])
  })

  it('refuses a reference standing in for the confirmation', () => {
    expect(findHumanConfirmationWrites(wipe(false), wipe('<start.confirm>'))).toHaveLength(1)
  })

  it("keeps a person's confirmation the write leaves as it was", () => {
    expect(findHumanConfirmationWrites(wipe(true), wipe(true))).toEqual([])
  })

  it("takes back a person's confirmation when the write retargets the confirmed block", () => {
    const otherDevice = block('b1', 'intune', {
      operation: 'intune_wipe_device',
      managedDeviceId: 'device-2',
      confirmAction: true,
    })
    expect(findHumanConfirmationWrites(wipe(true), otherDevice)).toEqual([
      expect.objectContaining({ kind: 'reused', field: 'confirmAction' }),
    ])

    const entry = (managedDeviceId: string) =>
      agentWithWipeTool({ managedDeviceId, confirmAction: 'true' })
    expect(findHumanConfirmationWrites(entry('device-1'), entry('device-2'))).toEqual([
      expect.objectContaining({ kind: 'reused', toolIndex: 0, param: 'confirmAction' }),
    ])
  })

  it('allows unconfirming', () => {
    expect(findHumanConfirmationWrites(wipe(true), wipe(false))).toEqual([])
  })

  it('refuses a confirmation carried onto a different operation', () => {
    const reboot = block('b1', 'intune', {
      operation: 'intune_reboot_device',
      managedDeviceId: 'device-1',
      confirmAction: true,
    })
    expect(findHumanConfirmationWrites(reboot, wipe(true))).toHaveLength(1)
  })

  it('does not judge a confirmation the block no longer runs', () => {
    const list = block('b1', 'intune', { operation: 'intune_list_devices', confirmAction: true })
    expect(findHumanConfirmationWrites(wipe(true), list)).toEqual([])
    expect(findHumanConfirmationWrites(list, wipe(true))).toHaveLength(1)
  })

  it("refuses an agent's confirmed tool entry moved to another operation through its params", () => {
    const entry = (operation: string) =>
      block('a1', 'agent', {
        tools: [{ type: 'intune', params: { operation, confirmAction: true } }],
      })
    expect(
      findHumanConfirmationWrites(entry('intune_reboot_device'), entry('intune_wipe_device'))
    ).toHaveLength(1)
  })

  it("refuses a confirmation on an agent's tool entry, and keeps a person's", () => {
    const confirmed = agentWithWipeTool({ managedDeviceId: 'device-1', confirmAction: 'true' })
    expect(
      findHumanConfirmationWrites(agentWithWipeTool({ managedDeviceId: 'device-1' }), confirmed)
    ).toEqual([
      expect.objectContaining({
        blockId: 'a1',
        field: 'tools',
        toolIndex: 0,
        param: 'confirmAction',
      }),
    ])
    expect(findHumanConfirmationWrites(confirmed, confirmed)).toEqual([])
  })

  it('clears what it refuses', () => {
    const blocks = { ...wipe(true), ...agentWithWipeTool({ confirmAction: true }) }
    clearHumanConfirmationWrites(blocks, findHumanConfirmationWrites({}, blocks))
    expect(blocks.b1.subBlocks.confirmAction.value).toBeNull()
    expect(blocks.a1.subBlocks.tools.value).toEqual([
      { type: 'intune', operation: 'intune_wipe_device', params: {} },
    ])
    expect(findHumanConfirmationWrites({}, blocks)).toEqual([])
  })
})
