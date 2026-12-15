import type { ReactNode } from 'react'
import type { Metadata, Viewport } from 'next'
import { SITE_METADATA, SITE_VIEWPORT } from '@/app/_shell/site-metadata'
import { SiteRootLayout } from '@/app/_shell/site-root-layout'

export const viewport: Viewport = SITE_VIEWPORT

export const metadata: Metadata = SITE_METADATA

interface InterfacesLayoutProps {
  children: ReactNode
}
export default function InterfacesLayout({ children }: InterfacesLayoutProps) {
  return <SiteRootLayout>{children}</SiteRootLayout>
}
