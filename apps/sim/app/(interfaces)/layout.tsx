import type { ReactNode } from 'react'
import type { Metadata, Viewport } from 'next'
import { SITE_VIEWPORT, SiteRootLayout } from '@/app/_shell/site-root-layout'
import { SITE_METADATA } from '@/app/_shell/site-metadata'

export const viewport: Viewport = SITE_VIEWPORT

export const metadata: Metadata = SITE_METADATA

interface InterfacesLayoutProps {
  children: ReactNode
}
export default function InterfacesLayout({ children }: InterfacesLayoutProps) {
  return <SiteRootLayout>{children}</SiteRootLayout>
}
