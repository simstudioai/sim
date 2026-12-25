import type { ReactNode } from 'react'
import type { Metadata, Viewport } from 'next'
import '@/app/(product)/_styles/bootstrap.css'
import '@sim/emcn-platform/styles/platform.css'
import { DEPLOYMENT_SHAPE_ATTRIBUTE } from '@/lib/core/config/deployment-projection'
import { PUBLIC_ENV_ATTRIBUTE } from '@/lib/core/config/env'
import { isHosted } from '@/lib/core/config/env-flags'
import {
  deploymentShapeHtmlAttributes,
  publicEnvHtmlAttributes,
} from '@/lib/core/config/public-env'
import { isTelemetryDisabled } from '@/lib/monitoring/otlp'
import { AppAnalytics, AppHead } from '@/app/_shell/app-document'
import { BrowserTelemetry } from '@/app/_shell/providers/browser-telemetry'
import { SITE_METADATA, SITE_VIEWPORT } from '@/app/_shell/site-metadata'
import { ConsentBanner } from '@/app/(product)/_components/consent-banner/consent-banner'
import { DesktopUpdateGate } from '@/app/(product)/_components/desktop-update-gate/desktop-update-gate'
import { ProductShell } from '@/app/(product)/_components/product-shell'

export const metadata: Metadata = SITE_METADATA

/** The keyboard resizes the shell's `100dvh` frame, so the chat composer stays above it. */
export const viewport: Viewport = SITE_VIEWPORT

/**
 * The product's own root: the design system's bootstrap and stylesheet, never the site's legacy
 * globals, around the one shell every organization and workspace page shares. Next reloads the
 * document when a navigation crosses into another root.
 */
export default function ProductRootLayout({ children }: { children: ReactNode }) {
  return (
    // The Workflows tab's persisted editor stores write their sizes onto this element as they
    // rehydrate, before React does.
    <html
      lang='en'
      suppressHydrationWarning
      data-public-env={publicEnvHtmlAttributes()[PUBLIC_ENV_ATTRIBUTE]}
      data-deployment-shape={deploymentShapeHtmlAttributes()[DEPLOYMENT_SHAPE_ATTRIBUTE]}
    >
      <head>
        <AppHead />
      </head>
      <body>
        <DesktopUpdateGate />
        <AppAnalytics consentBanner={<ConsentBanner theme='system' />}>
          <ProductShell
            telemetry={
              <BrowserTelemetry disabled={isTelemetryDisabled()} consentRequired={isHosted} />
            }
          >
            {children}
          </ProductShell>
        </AppAnalytics>
      </body>
    </html>
  )
}
