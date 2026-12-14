import type { ReactNode } from 'react'
import type { Metadata, Viewport } from 'next'
import { SITE_VIEWPORT, SiteRootLayout } from '@/app/_shell/site-root-layout'
import { generateBrandedMetadata } from '@/ee/whitelabeling'

export const viewport: Viewport = SITE_VIEWPORT

export const metadata: Metadata = generateBrandedMetadata()

interface MeetingWindowLayoutProps {
  children: ReactNode
}

/** Root layout for the meeting window Sim Desktop opens beside a call, outside the product shell. */
export default function MeetingWindowLayout({ children }: MeetingWindowLayoutProps) {
  return <SiteRootLayout>{children}</SiteRootLayout>
}
