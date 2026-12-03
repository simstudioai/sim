import { AuthLinkButton as ChipLink } from '@sim/auth-ui'
import type { Metadata } from 'next'
import { getSession } from '@/lib/auth'
import { CREDENTIAL_GROUP_OAUTH_FAILURE_MESSAGES } from '@/lib/credential-groups/oauth-completion'
import { APP_ENTRY_PATH } from '@/lib/navigation/paths'
import { AuthHeader, AuthShell } from '@/app/(auth)/components'
import { CredentialGroupCompletionHandoff } from '@/app/credential-groups/complete/completion-handoff'
import { resolveCredentialGroupCompletionView } from '@/app/credential-groups/complete/completion-view'

export const metadata: Metadata = {
  title: 'Accounts connected',
  robots: { index: false, follow: false },
}

export const dynamic = 'force-dynamic'

export default async function CredentialGroupCompletePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const session = await getSession()
  const { failure, completionId, integrationsHref, slackReturnHref } =
    await resolveCredentialGroupCompletionView({
      searchParams: await searchParams,
      userId: session?.user.id,
    })
  const error = failure ? CREDENTIAL_GROUP_OAUTH_FAILURE_MESSAGES[failure] : undefined
  /** Rendered only as links the person clicks: no automatic hop to an external scheme. */
  const appLink =
    error || integrationsHref ? (
      <ChipLink href={integrationsHref ?? APP_ENTRY_PATH}>
        {integrationsHref ? 'Return to Integrations' : 'Open Sim'}
      </ChipLink>
    ) : null
  const slackLink = slackReturnHref ? (
    <ChipLink href={slackReturnHref} variant='primary'>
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
          (integrationsHref
            ? 'Returning to Integrations.'
            : slackReturnHref
              ? 'Your accounts are ready to use.'
              : 'Your accounts are ready to use — you can close this tab.')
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
