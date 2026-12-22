import type { Metadata } from 'next'
import { isSelfServeRegistrationClosed } from '@/lib/core/config/env-flags'
import { AuthShell } from '@/app/(auth)/components'
import { AttributionCapture } from '@/app/_shell/consent/attribution-capture'
import { SignUpMarker } from '@/app/_shell/consent/sign-up-marker'

export const metadata: Metadata = {
  robots: { index: false, follow: false },
}

/**
 * Pages with a form under this layout take no Suspense boundary and no `loading.tsx`. A boundary
 * hydrates after the layout, and when the layout updates while the form's script is still loading,
 * React discards the server-rendered form with whatever was typed in it and renders an empty one.
 * The session, cookie consent and Auth portal contexts all update that early.
 */
export default function AuthLayout({ children }: { children: React.ReactNode }) {
  return (
    <AuthShell registrationDisabled={isSelfServeRegistrationClosed}>
      {children}
      <AttributionCapture />
      <SignUpMarker />
    </AuthShell>
  )
}
