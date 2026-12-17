import type { Metadata } from 'next'
import { isSelfServeRegistrationClosed } from '@/lib/core/config/env-flags'
import { AttributionCapture } from '@/app/_shell/consent/attribution-capture'
import { SignUpMarker } from '@/app/_shell/consent/sign-up-marker'
import { AuthShell } from '@/app/(auth)/components'

export const metadata: Metadata = {
  robots: { index: false, follow: false },
}

export default function AuthLayout({ children }: { children: React.ReactNode }) {
  return (
    <AuthShell registrationDisabled={isSelfServeRegistrationClosed}>
      {children}
      <AttributionCapture />
      <SignUpMarker />
    </AuthShell>
  )
}
