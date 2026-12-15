import { createExecutionContext } from '@sim/testing'
import { describe, expect, it, vi } from 'vitest'
import { executeTool } from '@/tools'

vi.unmock('@/tools/metadata')

const REFUSAL = 'A run Copilot starts cannot send "intune_wipe_device"'

/** A wipe called from a run, as a person's run or as one Copilot started (here or in a tab). */
function wipeFrom(startedByCopilot: boolean) {
  return executeTool(
    'intune_wipe_device',
    { managedDeviceId: 'device-1', confirmAction: true },
    {
      executionContext: {
        ...createExecutionContext({ workflowId: 'wf-1' }),
        executorDelegationOrigin: {
          workflowId: 'wf-1',
          ...(startedByCopilot ? { startedByCopilot: true as const } : {}),
        },
      },
    }
  )
}

describe('a run Copilot starts', () => {
  it('never sends an action only a person may confirm', async () => {
    expect(await wipeFrom(true)).toMatchObject({
      success: false,
      error: expect.stringContaining(REFUSAL),
    })
  })

  it("leaves a person's run to the tool itself", async () => {
    const result = await wipeFrom(false)
    expect(result.error ?? '').not.toContain(REFUSAL)
  })
})
