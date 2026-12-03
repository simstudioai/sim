import { AuthLinkButton as ChipLink } from '@sim/auth-ui'
import type { Metadata } from 'next'
import { getSession } from '@/lib/auth'
import { CREDENTIAL_GROUP_OAUTH_FAILURE_MESSAGES } from '@/lib/credential-groups/oauth-completion'
import { APP_ENTRY_PATH } from '@/lib/navigation/paths'
import { AuthHeader, AuthShell } from '@/app/(auth)/components'
import { CredentialGroupCompletionHandoff } from '@/app/credential-groups/complete/completion-handoff'
import { resolveCredentialGroupCompletionView } from '@/app/credential-groups/complete/completion-view'

interface CredentialGroupCompletePageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}

export async function generateMetadata({
  searchParams,
}: CredentialGroupCompletePageProps): Promise<Metadata> {
  const { oauth } = await searchParams
  return {
    title: oauth === undefined ? 'Accounts connected' : 'Account not connected',
    robots: { index: false, follow: false },
  }
}

export const dynamic = 'force-dynamic'

export default async function CredentialGroupCompletePage({
  searchParams,
}: CredentialGroupCompletePageProps) {
  const query = await searchParams
  /** Only a stored Slack return is bound to the viewer, so only then is the session read. */
  const session = query.returnId ? await getSession() : null
  const { failure, completionId, integrationsHref, slackReturnHref } =
    await resolveCredentialGroupCompletionView({ searchParams: query, userId: session?.user.id })
  const error = failure ? CREDENTIAL_GROUP_OAUTH_FAILURE_MESSAGES[failure] : undefined
  /**
   * Rendered only as links the person clicks: no automatic hop to an external scheme. After a
   * failure, Integrations is where the connection started, so it is the way to try again.
   */
  const appLink =
    error || integrationsHref ? (
      <ChipLink
        href={integrationsHref ?? APP_ENTRY_PATH}
        variant={error && integrationsHref ? 'primary' : undefined}
      >
        {integrationsHref ? (error ? 'Try again' : 'Return to Integrations') : 'Open Sim'}
      </ChipLink>
    ) : null
  const slackLink = slackReturnHref ? (
    <ChipLink href={slackReturnHref} variant={error ? undefined : 'primary'}>
      Return to Slack
    </ChipLink>
  ) : null
  return (
    <AuthShell>
      {completionId && (
        <CredentialGroupCompletionHandoff
          completionId={completionId}
          failure={failure}
          returnHref={integrationsHref}
        />
      )}
      <AuthHeader
        title={error ? 'Account not connected' : 'Accounts connected'}
        description={
          error ??
          (slackReturnHref
            ? 'Return to Slack to continue.'
            : integrationsHref
              ? 'Returning to Integrations.'
              : 'Your accounts are ready to use. You can close this tab.')
        }
      />
      {(appLink || slackLink) && (
        <div className='au:mt-6 au:flex au:justify-center au:gap-2'>
          {appLink}
          {slackLink}
        </div>
      )}
    </AuthShell>
  )
}
