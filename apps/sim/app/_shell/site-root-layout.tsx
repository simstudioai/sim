import { ToastProvider } from '@sim/emcn-legacy'
import Script from 'next/script'
import { NuqsAdapter } from 'nuqs/adapters/next/app'
import { PasteGuard } from '@/components/paste-guard/paste-guard'
import { SettingsNavigationGuard } from '@/components/settings/settings-navigation-guard'
import { BrowserTelemetry } from '@/app/_shell/providers/browser-telemetry'
import { ToastSink } from '@/app/_shell/toast-sink'
import '@/app/_styles/globals.css'
import { SessionProvider } from '@/lib/auth/session-provider'
import { isHosted, isReactGrabEnabled, isReactScanEnabled } from '@/lib/core/config/env-flags'
import {
  deploymentShapeHtmlAttributes,
  publicEnvHtmlAttributes,
} from '@/lib/core/config/public-env'
import { isTelemetryDisabled } from '@/lib/monitoring/otlp'
import { AppAnalytics, AppHead } from '@/app/_shell/app-document'
import { ConsentBanner } from '@/app/_shell/consent/consent-banner'
import { DesktopUpdateGate } from '@/app/_shell/desktop-update-gate'
import { DesktopUpdateNotification } from '@/app/_shell/desktop-update-notification'
import { HydrationErrorHandler } from '@/app/_shell/hydration-error-handler'
import { QueryProvider } from '@/app/_shell/providers/query-provider'
import { ThemeProvider } from '@/app/_shell/providers/theme-provider'
import { TooltipProvider } from '@/app/_shell/providers/tooltip-provider'
import { season } from '@/app/_styles/fonts/season/season'

interface SiteRootLayoutProps {
  children: React.ReactNode
}

/**
 * The `<html>` document shared by every site root layout (each top-level route
 * group outside the product). Each root layout also exports `SITE_VIEWPORT` and
 * its branded `metadata` (`site-metadata.ts`), since Next reads those only from
 * the layout module itself.
 */
export function SiteRootLayout({ children }: SiteRootLayoutProps) {
  const application = (
    <ToastProvider>
      <ToastSink />
      <SettingsNavigationGuard />
      <DesktopUpdateNotification />
      <PasteGuard />
      <ThemeProvider>
        <QueryProvider>
          <SessionProvider>
            <BrowserTelemetry disabled={isTelemetryDisabled()} consentRequired={isHosted} />
            <TooltipProvider>{children}</TooltipProvider>
          </SessionProvider>
        </QueryProvider>
      </ThemeProvider>
    </ToastProvider>
  )

  return (
    <html
      lang='en'
      suppressHydrationWarning
      {...publicEnvHtmlAttributes()}
      {...deploymentShapeHtmlAttributes()}
    >
      <head>
        {isReactScanEnabled && (
          <Script
            src='https://unpkg.com/react-scan/dist/auto.global.js'
            crossOrigin='anonymous'
            strategy='beforeInteractive'
          />
        )}
        {isReactGrabEnabled && (
          <Script
            src='https://unpkg.com/react-grab/dist/index.global.js'
            crossOrigin='anonymous'
            strategy='beforeInteractive'
          />
        )}
        {isReactGrabEnabled && (
          <Script
            src='https://unpkg.com/@react-grab/cursor/dist/client.global.js'
            strategy='lazyOnload'
          />
        )}
        <AppHead />
        {/* Basic head hints that are not covered by the Metadata API */}
        <meta name='color-scheme' content='light dark' />
        <meta name='format-detection' content='telephone=no' />
        <meta httpEquiv='x-ua-compatible' content='ie=edge' />
      </head>
      <body className={`${season.variable} font-season`} suppressHydrationWarning>
        <HydrationErrorHandler />
        <DesktopUpdateGate />
        <NuqsAdapter>
          <AppAnalytics consentBanner={<ConsentBanner />}>{application}</AppAnalytics>
        </NuqsAdapter>
      </body>
    </html>
  )
}
