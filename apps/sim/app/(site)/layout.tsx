import type { Metadata, Viewport } from 'next'
import { SITE_METADATA, SITE_VIEWPORT } from '@/app/_shell/site-metadata'
import { SiteRootLayout } from '@/app/_shell/site-root-layout'

export const viewport: Viewport = SITE_VIEWPORT

export const metadata: Metadata = SITE_METADATA

interface SiteLayoutProps {
  children: React.ReactNode
}

/** Root layout for the standalone app routes (account, invite, desktop and OAuth handoffs, and so on). */
export default function SiteLayout({ children }: SiteLayoutProps) {
  return <SiteRootLayout>{children}</SiteRootLayout>
}
