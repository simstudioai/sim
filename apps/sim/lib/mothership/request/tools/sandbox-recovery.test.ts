import {
  mothershipAsyncRunsMock,
  mothershipAsyncRunsMockFns,
} from '@sim/testing/mocks/mothership-async-runs.mock'
import {
  remoteSandboxProviderMock,
  remoteSandboxProviderMockFns,
} from '@sim/testing/mocks/remote-sandbox-provider.mock'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/mothership/async-runs/repository', () => mothershipAsyncRunsMock)
vi.mock('@/lib/execution/remote-sandbox/provider', () => remoteSandboxProviderMock)

import { recoverSandboxProcesses } from '@/lib/mothership/request/tools/sandbox-recovery'

const { mockResolveProvider, mockGetSandboxProvider } = remoteSandboxProviderMockFns
const settle = mothershipAsyncRunsMockFns.mockSettleSimSandboxProcess
const stops = { e2b: vi.fn(), daytona: vi.fn(), kubernetes: vi.fn() }

const receipt = {
  id: 'process-1',
  sandboxId: 'sandbox-1',
  sessionKey: 'chat-1',
  toolCallId: 'tool-1',
}

describe('recoverSandboxProcesses', () => {
  beforeEach(() => {
    settle.mockResolvedValue(undefined)
    for (const stop of Object.values(stops)) stop.mockResolvedValue(undefined)
    // The deployment has since switched to Daytona.
    mockResolveProvider.mockReturnValue({ id: 'daytona', stopSessionProcess: stops.daytona })
    mockGetSandboxProvider.mockImplementation((id: string) =>
      id in stops ? { id, stopSessionProcess: stops[id as keyof typeof stops] } : undefined
    )
  })

  it('stops a receipt that names no provider through E2B, which wrote every such receipt', async () => {
    await recoverSandboxProcesses([receipt], AbortSignal.timeout(5_000))

    expect(stops.e2b).toHaveBeenCalledOnce()
    expect(stops.daytona).not.toHaveBeenCalled()
    expect(settle).toHaveBeenCalledExactlyOnceWith('tool-1', 'process-1')
  })

  it('stops a receipt through the provider it names, not the selected one', async () => {
    await recoverSandboxProcesses(
      [{ ...receipt, providerId: 'kubernetes' }],
      AbortSignal.timeout(5_000)
    )

    expect(stops.kubernetes).toHaveBeenCalledOnce()
    expect(stops.daytona).not.toHaveBeenCalled()
    expect(settle).toHaveBeenCalledOnce()
  })

  it('leaves a receipt naming a provider this release does not know unresolved', async () => {
    await recoverSandboxProcesses([{ ...receipt, providerId: 'boxd' }], AbortSignal.timeout(5_000))

    expect(Object.values(stops).some((stop) => stop.mock.calls.length > 0)).toBe(false)
    expect(settle).not.toHaveBeenCalled()
  })
})
