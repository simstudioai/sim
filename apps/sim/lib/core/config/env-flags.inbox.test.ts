import { describe, expect, it, vi } from 'vitest'

vi.unmock('@/lib/core/config/env')
vi.unmock('@/lib/core/config/env-flags')

const SELF_HOSTED_URL = 'https://sim.example.com'
const INBOX_KEYS = { COPILOT_API_KEY: 'copilot-key', AGENTMAIL_API_KEY: 'agentmail-key' }

/**
 * A fresh server process with `vars` set: its inbox flags, and whether the settings nav unlocks
 * the Sim Mailer tab from the deployment shape it resolves. The flags are module constants, so
 * each case re-evaluates the modules against its own environment.
 */
async function loadDeployment(vars: Record<string, string>) {
  vi.resetModules()
  vi.stubEnv('NEXT_PUBLIC_APP_URL', SELF_HOSTED_URL)
  for (const name of ['COPILOT_API_KEY', 'AGENTMAIL_API_KEY', 'INBOX_ENABLED']) {
    vi.stubEnv(name, undefined)
  }
  for (const [name, value] of Object.entries(vars)) vi.stubEnv(name, value)
  const flags = await import('@/lib/core/config/env-flags')
  const { resolveDeploymentShape } = await import('@/lib/core/config/deployment-shape')
  const { isSelfHostedOverrideEnabled } = await import('@/components/settings/navigation')
  return {
    flags,
    inboxTabUnlocked: isSelfHostedOverrideEnabled('inbox', resolveDeploymentShape()),
  }
}

describe('Sim Mailer availability on a self-hosted deployment without billing', () => {
  it('hides the tab when neither key is set, but keeps the entitlement', async () => {
    const { flags, inboxTabUnlocked } = await loadDeployment({})

    expect(inboxTabUnlocked).toBe(false)
    expect(flags.isInboxEnabled).toBe(false)
    expect(flags.isInboxDeploymentEntitled).toBe(true)
  })

  it('hides the tab with the Chat key but no AgentMail key', async () => {
    const { inboxTabUnlocked } = await loadDeployment({ COPILOT_API_KEY: 'copilot-key' })

    expect(inboxTabUnlocked).toBe(false)
  })

  it('hides the tab with the AgentMail key but no Chat key', async () => {
    const { inboxTabUnlocked } = await loadDeployment({ AGENTMAIL_API_KEY: 'agentmail-key' })

    expect(inboxTabUnlocked).toBe(false)
  })

  it('shows the tab once both keys are set', async () => {
    const { flags, inboxTabUnlocked } = await loadDeployment(INBOX_KEYS)

    expect(inboxTabUnlocked).toBe(true)
    expect(flags.isInboxEnabled).toBe(true)
  })

  it('keeps the tab hidden when the operator turns inbox off', async () => {
    const { flags, inboxTabUnlocked } = await loadDeployment({
      ...INBOX_KEYS,
      INBOX_ENABLED: 'false',
    })

    expect(inboxTabUnlocked).toBe(false)
    expect(flags.isInboxDeploymentEntitled).toBe(false)
  })
})
