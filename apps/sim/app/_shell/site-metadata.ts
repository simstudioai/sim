import { INTEGRATION_COUNT_LABEL } from '@sim/deployment-config/integration-claims'
import type { Metadata, Viewport } from 'next'
import { getBaseUrl } from '@/lib/core/utils/urls'

const SUMMARY_FULL = `Sim is the open-source AI workspace where teams build, deploy, and manage AI agents. Connect ${INTEGRATION_COUNT_LABEL} integrations and every major LLM to create agents that automate real work — visually, conversationally, or with code. Trusted by over 100,000 builders — from startups to Fortune 500 companies. SOC 2 Type II audited.`
const SUMMARY_SHORT = `Sim is the open-source AI workspace where teams build, deploy, and manage AI agents. Connect ${INTEGRATION_COUNT_LABEL} integrations and every major LLM to create agents that automate real work.`

/**
 * Metadata every root layout exports. Deliberately sets no `alternates.canonical`
 * or `openGraph.url`: a fixed value would make each page claim the home page as
 * its canonical.
 */
export const SITE_METADATA: Metadata = {
  title: {
    template: '%s | Sim',
    default: 'Sim',
  },
  description: SUMMARY_SHORT,
  applicationName: 'Sim',
  authors: [{ name: 'Sim' }],
  generator: 'Next.js',
  keywords: [
    'AI workspace',
    'AI agent builder',
    'AI agent workflow builder',
    'build AI agents',
    'visual workflow builder',
    'AI agents',
    'AI agent platform',
    'open-source AI agents',
    'agentic workflows',
    'LLM orchestration',
    'AI integrations',
    'knowledge base',
    'AI automation',
    'workflow builder',
    'AI workflow orchestration',
    'enterprise AI',
    'AI agent deployment',
    'intelligent automation',
    'AI tools',
  ],
  referrer: 'origin-when-cross-origin',
  creator: 'Sim',
  publisher: 'Sim',
  metadataBase: new URL(getBaseUrl()),
  robots: {
    index: true,
    follow: true,
    googleBot: {
      index: true,
      follow: true,
      'max-image-preview': 'large',
      'max-video-preview': -1,
      'max-snippet': -1,
    },
  },
  openGraph: {
    type: 'website',
    locale: 'en_US',
    title: 'Sim',
    description: SUMMARY_FULL,
    siteName: 'Sim',
    images: [
      {
        url: '/logo/426-240/reverse/small.png',
        width: 2130,
        height: 1200,
        alt: 'Sim',
      },
    ],
  },
  twitter: {
    card: 'summary_large_image',
    title: 'Sim',
    description: SUMMARY_FULL,
    images: ['/logo/426-240/reverse/small.png'],
    creator: '@simdotai',
    site: '@simdotai',
  },
  manifest: '/manifest.webmanifest',
  icons: {
    icon: [
      { url: '/icon.svg', type: 'image/svg+xml', sizes: 'any' },
      { url: '/favicon/favicon-16x16.png', sizes: '16x16', type: 'image/png' },
      { url: '/favicon/favicon-32x32.png', sizes: '32x32', type: 'image/png' },
      {
        url: '/favicon/android-chrome-192x192.png',
        sizes: '192x192',
        type: 'image/png',
      },
      {
        url: '/favicon/android-chrome-512x512.png',
        sizes: '512x512',
        type: 'image/png',
      },
    ],
    apple: '/favicon/apple-touch-icon.png',
    shortcut: '/icon.svg',
  },
  appleWebApp: {
    capable: true,
    statusBarStyle: 'default',
    title: 'Sim',
  },
  formatDetection: {
    telephone: false,
  },
  category: 'technology',
  other: {
    'apple-mobile-web-app-capable': 'yes',
    'mobile-web-app-capable': 'yes',
    'msapplication-TileColor': '#33C482',
    'msapplication-config': 'none',
  },
}

/** The viewport every root layout exports, the product's too; Next reads it only from a layout. */
export const SITE_VIEWPORT: Viewport = {
  width: 'device-width',
  initialScale: 1,
  interactiveWidget: 'resizes-content',
  themeColor: [
    { media: '(prefers-color-scheme: light)', color: '#ffffff' },
    { media: '(prefers-color-scheme: dark)', color: '#0c0c0c' },
  ],
}
