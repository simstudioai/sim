import { isValidUuid } from '@sim/utils/id'
import {
  type ConnectReturnDestination,
  connectReturnHref,
  parseConnectReturnDestination,
} from '@/lib/credential-groups/connect-return'
import {
  CREDENTIAL_GROUP_OAUTH_FAILURE_MESSAGES,
  type CredentialGroupOAuthFailure,
  isCredentialGroupOAuthFailure,
} from '@/lib/credential-groups/oauth-completion'
import { organizationRoutes } from '@/lib/navigation/paths'

type CompletionSearchParams = Record<string, string | string[] | undefined>

export interface CredentialGroupCompletionView {
  failure?: CredentialGroupOAuthFailure
  /** What the page says about {@link failure}. */
  error?: string
  /** The opener tab's correlation ID, for the cross-tab completion handoff. */
  completionId?: string
  /** Back to the organization's Integrations page, for a connection started there. */
  integrationsHref?: string
  /** "Return to Slack", for a connection a Slack workflow asked for. */
  slackHref?: string
}

function single(value: string | string[] | undefined): string | undefined {
  return typeof value === 'string' ? value : undefined
}

/** An expired attempt a Slack workflow asked for is retried from Slack. */
function failureMessage(
  failure: CredentialGroupOAuthFailure,
  returnTo: ConnectReturnDestination | undefined
): string {
  return failure === 'expired' && returnTo === 'slack'
    ? 'This connection attempt expired. Go back to Slack and tap Connect again.'
    : CREDENTIAL_GROUP_OAUTH_FAILURE_MESSAGES[failure]
}

/**
 * Resolves what the completion page shows from its query. `return` names only a fixed
 * destination, so a forged one can at most offer to open Slack.
 */
export function resolveCredentialGroupCompletionView(
  searchParams: CompletionSearchParams
): CredentialGroupCompletionView {
  const oauth = searchParams.oauth
  const completionId = single(searchParams.completionId)
  const organizationId = single(searchParams.organizationId)
  const returnTo = parseConnectReturnDestination(single(searchParams.return))
  const failure =
    oauth === undefined ? undefined : isCredentialGroupOAuthFailure(oauth) ? oauth : 'failed'
  const integrationsHref =
    organizationId && organizationId.length <= 128
      ? organizationRoutes(encodeURIComponent(organizationId)).integrations
      : undefined
  return {
    ...(failure ? { failure, error: failureMessage(failure, returnTo) } : {}),
    ...(completionId && isValidUuid(completionId) ? { completionId } : {}),
    ...(integrationsHref ? { integrationsHref } : {}),
    ...(returnTo ? { slackHref: connectReturnHref(returnTo) } : {}),
  }
}
