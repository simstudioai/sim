import { AuthLinkButton, AuthStatusContent } from '@sim/auth-ui'
import type { Metadata } from 'next'
import { AuthShell } from '@/app/(auth)/components'

export const metadata: Metadata = {
  title: 'Page not found',
  robots: { index: false, follow: true },
}

/**
 * Return home is a document navigation: `/` is served outside the app router, by the proxy or the
 * public website. No Back: a visitor who lands here directly has no history to go back to.
 */
export default function NotFound() {
  return (
    <AuthShell>
      <AuthStatusContent title='Page not found'>
        <AuthLinkButton variant='primary' href='/'>
          Return home
        </AuthLinkButton>
      </AuthStatusContent>
    </AuthShell>
  )
}
