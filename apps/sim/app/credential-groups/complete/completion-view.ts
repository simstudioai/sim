import { isValidUuid } from '@sim/utils/id'
import { readCredentialGroupCompletionReturn } from '@/lib/credential-groups/completion-return'
import {
  type CredentialGroupOAuthFailure,
  isCredentialGroupOAuthFailure,
} from '@/lib/credential-groups/oauth-completion'
import { organizationRoutes } from '@/lib/navigation/paths'

type CompletionSearchParams = Record<string, string | string[] | undefined>

export interface CredentialGroupCompletionView {
  failure?: CredentialGroupOAuthFailure
  /** The opener tab's correlation ID, for the cross-tab completion handoff. */
  completionId?: string
  /** Back to the organization's Integrations page, for a connection started there. */
  integrationsHref?: string
  /** A "Return to Slack" destination, only ever from server-held state bound to the viewer. */
  slackReturnHref?: string
}

function single(value: string | string[] | undefined): string | undefined {
  return typeof value === 'string' ? value : undefined
}

/**
 * Resolves what the completion page shows from its query and the signed-in viewer. A Slack
 * destination comes only from `returnId`, an opaque ID the server stored for this viewer; a
 * `return` URL in the query is never read.
 */
export async function resolveCredentialGroupCompletionView({
  searchParams,
  userId,
}: {
  searchParams: CompletionSearchParams
  userId: string | undefined
}): Promise<CredentialGroupCompletionView> {
  const oauth = searchParams.oauth
  const completionId = single(searchParams.completionId)
  const organizationId = single(searchParams.organizationId)
  const slackReturnHref = await readCredentialGroupCompletionReturn({
    returnId: single(searchParams.returnId),
    userId,
  })
  return {
    ...(oauth === undefined
      ? {}
      : { failure: isCredentialGroupOAuthFailure(oauth) ? oauth : 'failed' }),
    ...(completionId && isValidUuid(completionId) ? { completionId } : {}),
    ...(organizationId && organizationId.length <= 128
      ? { integrationsHref: organizationRoutes(encodeURIComponent(organizationId)).integrations }
      : {}),
    ...(slackReturnHref ? { slackReturnHref } : {}),
  }
}
