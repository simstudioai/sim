import { describe, expect, it, vi } from 'vitest'

vi.unmock('@/lib/core/config/env')
vi.unmock('@/lib/core/config/env-flags')

const SELF_HOSTED_URL = 'https://sim.example.com'
const INBOX_KEYS = { COPILOT_API_KEY: 'copilot-key', AGENTMAIL_API_KEY: 'agentmail-key' }

/**
 * A fresh server process's inbox flags with `vars` set. The flags are module constants, so each
 * case re-evaluates the module against its own environment.
 */
async function loadFlags(vars: Record<string, string>) {
  vi.resetModules()
  vi.stubEnv('NEXT_PUBLIC_APP_URL', SELF_HOSTED_URL)
  for (const name of ['COPILOT_API_KEY', 'AGENTMAIL_API_KEY', 'INBOX_ENABLED']) {
    vi.stubEnv(name, undefined)
  }
  for (const [name, value] of Object.entries(vars)) vi.stubEnv(name, value)
  return import('@/lib/core/config/env-flags')
}

describe('Sim Mailer availability on a self-hosted deployment without billing', () => {
  it('stays off when neither key is set, but keeps the entitlement', async () => {
    const flags = await loadFlags({})

    expect(flags.isInboxEnabled).toBe(false)
    expect(flags.isInboxDeploymentEntitled).toBe(true)
  })

  it('stays off with the Chat key but no AgentMail key', async () => {
    const flags = await loadFlags({ COPILOT_API_KEY: 'copilot-key' })

    expect(flags.isInboxEnabled).toBe(false)
  })

  it('stays off with the AgentMail key but no Chat key', async () => {
    const flags = await loadFlags({ AGENTMAIL_API_KEY: 'agentmail-key' })

    expect(flags.isInboxEnabled).toBe(false)
  })

  it('turns on once both keys are set', async () => {
    const flags = await loadFlags(INBOX_KEYS)

    expect(flags.isInboxEnabled).toBe(true)
  })

  it('stays off when the operator turns inbox off', async () => {
    const flags = await loadFlags({ ...INBOX_KEYS, INBOX_ENABLED: 'false' })

    expect(flags.isInboxEnabled).toBe(false)
    expect(flags.isInboxDeploymentEntitled).toBe(false)
  })
})
