import { describe, expect, it } from 'vitest'
import { ContentDeliveryUnobservedError } from '@/lib/core/application/content-delivery'
import {
  InsufficientScopeError,
  OAuthAccessTokenExpiredError,
} from '@/lib/core/application/oauth-authorization'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { KnowledgeUsageLimitExceededError } from '@/lib/knowledge/application/billing'
import { LiveReadError } from '@/lib/knowledge/live/read-error'
import { v2CaughtOrchestrationError } from '@/app/api/v2/lib/response'
import { callerErrorMessage } from '@/ee/sim-search/application/organization-tools'

/** The message the v2 envelope gives a classified failure, which the Search MCP has always shown. */
async function v2Message(error: unknown) {
  const response = v2CaughtOrchestrationError(error)
  if (!response) return undefined
  return ((await response.json()) as { error: { message: string } }).error.message
}

describe('callerErrorMessage', () => {
  it.each([
    ['a validation failure', new OrchestrationError('validation', 'Invalid live search query')],
    ['a forbidden failure', new OrchestrationError('forbidden', 'Search is not enabled')],
    ['an internal failure', new OrchestrationError('internal', 'database detail')],
    ['an unavailable failure', new OrchestrationError('unavailable', 'Route down')],
    ['an insufficient scope', new InsufficientScopeError('search:read')],
    ['an expired token', new OAuthAccessTokenExpiredError()],
    ['an unobserved content read', new ContentDeliveryUnobservedError()],
    ['an unclassified error', new Error('private backend detail')],
  ])('shows %s exactly as the v2 envelope did', async (_case, error) => {
    expect(callerErrorMessage(error)).toBe(await v2Message(error))
  })

  it('shows a provider read failure its own message', () => {
    expect(callerErrorMessage(new LiveReadError('Reconnect Jira', false))).toBe('Reconnect Jira')
  })

  it('shows a spent usage limit its own message, not a generic failure', () => {
    expect(callerErrorMessage(new KnowledgeUsageLimitExceededError('Upgrade to continue'))).toBe(
      'Upgrade to continue'
    )
  })
})
