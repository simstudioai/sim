import type { Metadata, Viewport } from 'next'
import { SITE_VIEWPORT, SiteRootLayout } from '@/app/_shell/site-root-layout'
import { SITE_METADATA } from '@/app/_shell/site-metadata'

export const viewport: Viewport = SITE_VIEWPORT

export const metadata: Metadata = SITE_METADATA

interface SiteLayoutProps {
  children: React.ReactNode
}

/** Root layout for the standalone app routes (account, invite, desktop and OAuth handoffs, and so on). */
export default function SiteLayout({ children }: SiteLayoutProps) {
  return <SiteRootLayout>{children}</SiteRootLayout>
}
