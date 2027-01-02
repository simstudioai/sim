import { AuthLinkButton, AuthStatusContent } from '@sim/auth-ui'
import type { Metadata } from 'next'
import { OAUTH_LINK_UNAVAILABLE_ERROR } from '@/lib/credentials/draft-constants'
import { APP_ENTRY_PATH } from '@/lib/navigation/paths'
import { AuthShell } from '@/app/(auth)/components'

export const metadata: Metadata = {
  title: 'Credential connected',
  robots: { index: false, follow: false },
}

interface CredentialConnectedPageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}

export default async function CredentialConnectedPage({
  searchParams,
}: CredentialConnectedPageProps) {
  const params = await searchParams
  const result = typeof params.result === 'string' ? params.result : undefined
  const error = Array.isArray(params.error) ? params.error[0] : params.error
  const connected = result === 'connected' && !error

  return (
    <AuthShell>
      <AuthStatusContent
        title={connected ? 'Credential connected' : 'Connection failed'}
        description={
          connected
            ? 'You can close this tab and return to the app that started the connection.'
            : error === OAUTH_LINK_UNAVAILABLE_ERROR
              ? 'This link expired or belongs to another Sim account. Sign in with the account that created it, or create a new link.'
              : 'Return to the app that started the connection and try again.'
        }
      >
        {connected ? null : (
          <AuthLinkButton variant='primary' href={APP_ENTRY_PATH}>
            Open Sim
          </AuthLinkButton>
        )}
      </AuthStatusContent>
    </AuthShell>
  )
}
