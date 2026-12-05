import { remoteSandboxMock } from '@sim/testing/mocks/remote-sandbox.mock'
import {
  remoteSandboxProviderMock,
  remoteSandboxProviderMockFns,
} from '@sim/testing/mocks/remote-sandbox-provider.mock'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/execution/remote-sandbox', () => remoteSandboxMock)
vi.mock('@/lib/execution/remote-sandbox/provider', () => remoteSandboxProviderMock)
vi.mock('@/lib/core/config/env-capabilities.server', () => ({
  getSelectedSandboxProviderId: () => 'kubernetes',
}))
vi.mock('@/lib/execution/remote-sandbox/kubernetes/settings', () => ({
  readKubernetesSandboxSettings: () => ({ namespace: 'sim-sandboxes' }),
}))

import { checkSandbox } from '@/lib/self-check/sandbox'

interface FakeSandbox {
  podAddress: string
  kill: ReturnType<typeof vi.fn>
  runCode: ReturnType<typeof vi.fn>
}

function fakeSandbox(address: string): FakeSandbox {
  return {
    podAddress: address,
    kill: vi.fn(async () => {}),
    runCode: vi.fn(async () => ({
      text: '',
      stdout: '',
      stderr: '',
      error: { name: 'RuntimeError', value: 'probe crashed', traceback: '' },
    })),
  }
}

/** A provider whose creates settle only when the test says so, in call order. */
function controlledProvider() {
  const pending: Array<{
    resolve: (sandbox: FakeSandbox) => void
    reject: (error: Error) => void
  }> = []
  const create = vi.fn(
    () =>
      new Promise<FakeSandbox>((resolve, reject) => {
        pending.push({ resolve, reject })
      })
  )
  remoteSandboxProviderMockFns.mockResolveProvider.mockReturnValue({ id: 'kubernetes', create })
  return { create, pending }
}

async function flush(): Promise<void> {
  for (let i = 0; i < 20; i++) await Promise.resolve()
}

afterEach(() => {
  remoteSandboxProviderMockFns.mockResolveProvider.mockReset()
})

describe('checkSandbox', () => {
  it('starts the neighbor and the probe sandbox together, so two cold starts share the budget', async () => {
    const { create, pending } = controlledProvider()
    const running = checkSandbox()
    await flush()

    expect(create).toHaveBeenCalledTimes(2)

    const neighbor = fakeSandbox('10.0.0.11')
    const prober = fakeSandbox('10.0.0.12')
    pending[0].resolve(neighbor)
    pending[1].resolve(prober)
    const results = await running

    expect(prober.runCode).toHaveBeenCalledTimes(1)
    expect(results.find((check) => check.name === 'sandbox.execution')?.status).toBe('fail')
    expect(neighbor.kill).toHaveBeenCalled()
    expect(prober.kill).toHaveBeenCalled()
  })

  it('kills the neighbor when the probe sandbox fails to start', async () => {
    const { pending } = controlledProvider()
    const running = checkSandbox()
    await flush()

    const neighbor = fakeSandbox('10.0.0.11')
    pending[0].resolve(neighbor)
    pending[1].reject(new Error('no capacity'))
    const results = await running

    expect(results.find((check) => check.name === 'sandbox.execution')?.status).toBe('fail')
    expect(neighbor.kill).toHaveBeenCalled()
  })

  it('kills the probe sandbox when the neighbor fails to start', async () => {
    const { pending } = controlledProvider()
    const running = checkSandbox()
    await flush()

    const prober = fakeSandbox('10.0.0.12')
    pending[0].reject(new Error('no capacity'))
    pending[1].resolve(prober)
    const results = await running

    expect(results.find((check) => check.name === 'sandbox.execution')?.status).toBe('fail')
    expect(prober.runCode).not.toHaveBeenCalled()
    expect(prober.kill).toHaveBeenCalled()
  })
})
