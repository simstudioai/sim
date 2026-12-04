import { beforeEach, describe, expect, it, vi } from 'vitest'

const { checkSandbox } = vi.hoisted(() => ({ checkSandbox: vi.fn() }))

vi.mock('@/lib/self-check/sandbox', () => ({ checkSandbox }))
vi.mock('@/lib/self-check/infrastructure', () => ({
  checkDatabase: async () => ({ name: 'database', status: 'pass', durationMs: 0, detail: '' }),
  checkMigrations: async () => ({ name: 'migrations', status: 'pass', durationMs: 0, detail: '' }),
  checkRedis: async () => ({ name: 'redis', status: 'pass', durationMs: 0, detail: '' }),
  checkRealtime: async () => ({ name: 'realtime', status: 'pass', durationMs: 0, detail: '' }),
}))

import { runSelfCheck } from '@/lib/self-check/run'

describe('runSelfCheck', () => {
  beforeEach(() => {
    checkSandbox.mockReset()
  })

  it('reports a sandbox check that threw as a failed check instead of rejecting', async () => {
    checkSandbox.mockRejectedValueOnce(new TypeError('boom'))
    const report = await runSelfCheck({ sandbox: true, realtime: false })
    expect(report.ok).toBe(false)
    expect(report.checks).toContainEqual(
      expect.objectContaining({
        name: 'sandbox.execution',
        status: 'fail',
        detail: 'error: TypeError',
      })
    )
  })
})
