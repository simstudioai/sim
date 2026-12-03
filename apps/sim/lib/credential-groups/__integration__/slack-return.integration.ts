/**
 * The "Return to Slack" destination against real Redis: it survives the OAuth attempt round trip,
 * and the completion page shows it only from a destination the server stored for the signed-in
 * viewer, never from a `return` URL in its own query.
 */
import { generateId } from '@sim/utils/id'
import { describe, expect, it } from 'vitest'
import { createCredentialGroupCompletionReturn } from '@/lib/credential-groups/completion-return'
import {
  consumeCredentialGroupOAuthAttempt,
  createCredentialGroupOAuthAttempt,
} from '@/lib/credential-groups/oauth-state'
import { resolveCredentialGroupCompletionView } from '@/app/credential-groups/complete/completion-view'

const SLACK_APP = 'slack://app?team=T123&id=A123'
const FORGED = 'https://slack.com/app_redirect?app=AFORGED'

describe('Slack return destination', () => {
  it('survives the OAuth attempt create and consume round trip', async () => {
    const { state } = await createCredentialGroupOAuthAttempt({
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
      returnTo: 'connect',
      returnUrl: SLACK_APP,
    })

    await expect(consumeCredentialGroupOAuthAttempt(state)).resolves.toMatchObject({
      returnTo: 'connect',
      returnUrl: SLACK_APP,
    })
  })

  it('shows no return button for a crafted completion link', async () => {
    const view = await resolveCredentialGroupCompletionView({
      searchParams: { return: FORGED },
      userId: generateId(),
    })

    expect(view.slackReturnHref).toBeUndefined()
  })

  it('shows the destination the server stored for the viewer, and only to them', async () => {
    const viewer = generateId()
    const returnId = await createCredentialGroupCompletionReturn({
      userId: viewer,
      returnUrl: SLACK_APP,
    })
    if (!returnId) throw new Error('Completion return was not stored')

    const own = await resolveCredentialGroupCompletionView({
      searchParams: { returnId, return: FORGED },
      userId: viewer,
    })
    const someoneElse = await resolveCredentialGroupCompletionView({
      searchParams: { returnId },
      userId: generateId(),
    })
    const signedOut = await resolveCredentialGroupCompletionView({
      searchParams: { returnId },
      userId: undefined,
    })

    expect(own.slackReturnHref).toBe(SLACK_APP)
    expect(someoneElse.slackReturnHref).toBeUndefined()
    expect(signedOut.slackReturnHref).toBeUndefined()
  })

  it('stores nothing for a destination outside the allowlist', async () => {
    await expect(
      createCredentialGroupCompletionReturn({
        userId: generateId(),
        returnUrl: 'https://evil.example/app_redirect?app=A1',
      })
    ).resolves.toBeUndefined()
  })
})
