import { AuthLinkButton as ChipLink } from '@sim/auth-ui'
import type { Metadata } from 'next'
import { APP_ENTRY_PATH } from '@/lib/navigation/paths'
import { AuthHeader, AuthShell } from '@/app/(auth)/components'
import { CredentialGroupCompletionHandoff } from '@/app/credential-groups/complete/completion-handoff'
import { resolveCredentialGroupCompletionView } from '@/app/credential-groups/complete/completion-view'
import { CredentialGroupLinkActions } from '@/app/credential-groups/link-states'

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
  const { failure, error, completionId, integrationsHref, slackHref } =
    resolveCredentialGroupCompletionView(query)
  // Rendered only as links the person clicks: no automatic hop to an external scheme. After a
  // failure, Integrations is where the connection started, so it is the way to try again; with
  // nowhere to retry, Open Sim is offered unless Slack is where the person came from.
  const appLink = integrationsHref ? (
    <ChipLink href={integrationsHref} variant={error ? 'primary' : undefined}>
      {error ? 'Try again' : 'Return to Integrations'}
    </ChipLink>
  ) : error && !slackHref ? (
    <ChipLink href={APP_ENTRY_PATH}>Open Sim</ChipLink>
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
          (slackHref
            ? 'Return to Slack to continue.'
            : integrationsHref
              ? 'Returning to Integrations.'
              : 'Your accounts are ready to use. You can close this tab.')
        }
      />
      {(appLink || slackHref) && (
        <CredentialGroupLinkActions
          slackHref={slackHref}
          slackPrimary={!integrationsHref || !error}
          connected={!error}
          className='au:mt-6'
        >
          {appLink}
        </CredentialGroupLinkActions>
      )}
    </AuthShell>
  )
}
