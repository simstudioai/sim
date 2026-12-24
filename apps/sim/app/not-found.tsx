import { AuthLinkButton, AuthStatusContent } from '@sim/auth-ui'
import type { Metadata } from 'next'
import { AuthShell } from '@/app/(auth)/components'
import { NotFoundBack } from '@/app/not-found-back'

export const metadata: Metadata = {
  title: 'Page not found',
  robots: { index: false, follow: true },
}

/**
 * Back to Sim is a document navigation: `/` is served outside the app router, by the proxy or the
 * public website. Back shows only when there is a page on this site to go back to.
 */
export default function NotFound() {
  return (
    <AuthShell>
      <AuthStatusContent
        title='Page not found'
        description="This page doesn't exist or has been moved."
      >
        <NotFoundBack />
        <AuthLinkButton variant='primary' href='/'>
          Back to Sim
        </AuthLinkButton>
      </AuthStatusContent>
    </AuthShell>
  )
}
