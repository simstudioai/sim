/**
 * The "Return to Slack" destination against real Redis. Failure modes: the destination lost on
 * the OAuth attempt round trip, lost when the person took too long at the provider (the callback
 * must still offer the way back), and a crafted completion link naming somewhere else.
 */
import { generateId } from '@sim/utils/id'
import { describe, expect, it, vi } from 'vitest'
import {
  type CredentialGroupOAuthAttempt,
  consumeCredentialGroupOAuthAttempt,
  createCredentialGroupOAuthAttempt,
} from '@/lib/credential-groups/oauth-state'
import { resolveCredentialGroupCompletionView } from '@/app/credential-groups/complete/completion-view'

function startAttempt() {
  return createCredentialGroupOAuthAttempt({
    provider: 'google-drive',
    organizationId: generateId(),
    userId: generateId(),
    email: 'person@example.com',
    enrollmentId: generateId(),
    credentialGroupId: generateId(),
    optionId: 'option-drive',
    authorizationAppId: 'google:app',
    scopeVersion: 1,
    requiredScopes: ['openid'],
    redirectUri: 'https://sim.test/api/auth/oauth2/callback/google-drive',
    invitationToken: generateId(),
    origin: 'connect',
    returnTo: 'slack',
  })
}

describe('Slack return destination', () => {
  it('survives the OAuth attempt create and consume round trip', async () => {
    const { state } = await startAttempt()

    await expect(consumeCredentialGroupOAuthAttempt(state)).resolves.toMatchObject({
      origin: 'connect',
      returnTo: 'slack',
    } satisfies Partial<CredentialGroupOAuthAttempt>)
  })

  it('is still known when the person took too long at the provider', async () => {
    const { state } = await startAttempt()
    vi.useFakeTimers({ now: Date.now() + 31 * 60 * 1000, toFake: ['Date'] })
    try {
      await expect(consumeCredentialGroupOAuthAttempt(state)).resolves.toEqual({
        expired: true,
        returnTo: 'slack',
      })
    } finally {
      vi.useRealTimers()
    }
  })

  it('offers only the Slack app, and tells an expired attempt to go back to Slack', () => {
    expect(
      resolveCredentialGroupCompletionView({ return: 'https://evil.example' }).slackReturnHref
    ).toBeUndefined()
    expect(resolveCredentialGroupCompletionView({ oauth: 'expired', return: 'slack' })).toEqual({
      failure: 'expired',
      error: 'This connection attempt expired. Go back to Slack and tap Connect again.',
      slackReturnHref: 'slack://open',
    })
  })
})
