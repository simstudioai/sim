import { AuthLinkButton as ChipLink } from '@sim/auth-ui'
import { isValidUuid } from '@sim/utils/id'
import type { Metadata } from 'next'
import {
  CREDENTIAL_GROUP_OAUTH_FAILURE_MESSAGES,
  isCredentialGroupOAuthFailure,
} from '@/lib/credential-groups/oauth-completion'
import { parseCredentialGroupReturnUrl } from '@/lib/credential-groups/return-url'
import { APP_ENTRY_PATH, organizationRoutes } from '@/lib/navigation/paths'
import { AuthHeader, AuthShell } from '@/app/(auth)/components'
import { CredentialGroupCompletionHandoff } from '@/app/credential-groups/complete/completion-handoff'

export const metadata: Metadata = {
  title: 'Accounts connected',
  robots: { index: false, follow: false },
}

export default async function CredentialGroupCompletePage({
  searchParams,
}: {
  searchParams: Promise<{
    oauth?: string | string[]
    completionId?: string | string[]
    organizationId?: string | string[]
    return?: string | string[]
  }>
}) {
  const { oauth, completionId, organizationId, return: rawReturnUrl } = await searchParams
  const failure =
    oauth === undefined ? undefined : isCredentialGroupOAuthFailure(oauth) ? oauth : 'failed'
  const returnHref =
    typeof organizationId === 'string' && organizationId.length > 0 && organizationId.length <= 128
      ? organizationRoutes(encodeURIComponent(organizationId)).integrations
      : undefined
  /** Rendered only as a link the person clicks: no automatic hop to an external scheme. */
  const slackReturnHref =
    typeof rawReturnUrl === 'string' ? parseCredentialGroupReturnUrl(rawReturnUrl)?.href : undefined
  const error = failure ? CREDENTIAL_GROUP_OAUTH_FAILURE_MESSAGES[failure] : undefined
  return (
    <AuthShell>
      {typeof completionId === 'string' && isValidUuid(completionId) && (
        <CredentialGroupCompletionHandoff
          completionId={completionId}
          failure={failure}
          returnHref={returnHref}
        />
      )}
      <AuthHeader
        title={error ? 'Account not connected' : 'Accounts connected'}
        description={
          error ??
          (returnHref
            ? 'Returning to Integrations.'
            : slackReturnHref
              ? 'Your account is ready to use.'
              : 'Your accounts are ready to use — you can close this tab.')
        }
      />
      {slackReturnHref ? (
        <div className='au:mt-6 au:flex au:justify-center'>
          <ChipLink href={slackReturnHref} variant='primary'>
            Return to Slack
          </ChipLink>
        </div>
      ) : (
        (error || returnHref) && (
          <div className='au:mt-6 au:flex au:justify-center'>
            <ChipLink href={returnHref ?? APP_ENTRY_PATH}>
              {returnHref ? 'Return to Integrations' : 'Open Sim'}
            </ChipLink>
          </div>
        )
      )}
    </AuthShell>
  )
}
