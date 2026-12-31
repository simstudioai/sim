import { describe, expect, it, vi } from 'vitest'

vi.unmock('@/lib/core/config/env')
vi.unmock('@/lib/core/config/env-flags')

/**
 * The deployment shape a fresh server process with `vars` set resolves. The flags are module
 * constants, so each case re-evaluates the modules against its own environment.
 */
async function chatEnabledWith(vars: Record<string, string>): Promise<boolean> {
  vi.resetModules()
  for (const name of ['COPILOT_API_KEY', 'NEXT_PUBLIC_CHAT_DISABLED']) vi.stubEnv(name, undefined)
  vi.stubEnv('NEXT_PUBLIC_APP_URL', 'https://sim.example.com')
  for (const [name, value] of Object.entries(vars)) vi.stubEnv(name, value)
  const { resolveDeploymentShape } = await import('@/lib/core/config/deployment-shape')
  return resolveDeploymentShape().chatEnabled
}

describe('Chat on a self-hosted deployment', () => {
  it('stays hidden without a Chat key', async () => {
    expect(await chatEnabledWith({})).toBe(false)
  })

  it('shows once COPILOT_API_KEY connects it', async () => {
    expect(await chatEnabledWith({ COPILOT_API_KEY: 'copilot-key' })).toBe(true)
  })

  it('stays hidden with a key when the operator turns it off', async () => {
    expect(
      await chatEnabledWith({ COPILOT_API_KEY: 'copilot-key', NEXT_PUBLIC_CHAT_DISABLED: 'true' })
    ).toBe(false)
  })
})

describe('Chat on Sim Cloud', () => {
  it('shows without a Chat key in the environment', async () => {
    expect(await chatEnabledWith({ NEXT_PUBLIC_APP_URL: 'https://www.sim.ai' })).toBe(true)
  })
})
