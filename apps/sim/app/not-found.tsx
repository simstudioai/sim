import { AuthStatusContent } from '@sim/auth-ui'
import type { Metadata } from 'next'
import { NotFoundActions } from '@/components/status-page/not-found-actions'
import { AuthShell } from '@/app/(auth)/components'

export const metadata: Metadata = {
  title: 'Page not found',
  robots: { index: false, follow: true },
}

export default function NotFound() {
  return (
    <AuthShell>
      <AuthStatusContent title='Page not found'>
        <NotFoundActions />
      </AuthStatusContent>
    </AuthShell>
  )
}
