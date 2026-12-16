import type { Metadata, Viewport } from 'next'
import { isSelfServeRegistrationClosed } from '@/lib/core/config/env-flags'
import { AttributionCapture } from '@/app/_shell/consent/attribution-capture'
import { SITE_VIEWPORT } from '@/app/_shell/site-metadata'
import { SiteRootLayout } from '@/app/_shell/site-root-layout'
import { AuthShell } from '@/app/(auth)/components'

export const viewport: Viewport = SITE_VIEWPORT

export const metadata: Metadata = {
  robots: { index: false, follow: false },
}

export default function AuthLayout({ children }: { children: React.ReactNode }) {
  return (
    <SiteRootLayout>
      <AuthShell registrationDisabled={isSelfServeRegistrationClosed}>
        {children}
        <AttributionCapture />
      </AuthShell>
    </SiteRootLayout>
  )
}
