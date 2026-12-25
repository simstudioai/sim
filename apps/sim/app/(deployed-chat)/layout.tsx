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
import { DeployedChatProviders } from '@/app/(product)/_lib/data/deployed-chat/providers'

export const metadata: Metadata = SITE_METADATA

export const viewport: Viewport = SITE_VIEWPORT

/**
 * The root for deployed chats: the product's design system without its shell, since a visitor may
 * have no account. It is its own root because every page under the product's asks for one.
 */
export default function DeployedChatRootLayout({ children }: { children: ReactNode }) {
  return (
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
        <AppAnalytics consentBanner={<ConsentBanner theme='light' />}>
          <DeployedChatProviders>
            <BrowserTelemetry disabled={isTelemetryDisabled()} consentRequired={isHosted} />
            {children}
          </DeployedChatProviders>
        </AppAnalytics>
      </body>
    </html>
  )
}
