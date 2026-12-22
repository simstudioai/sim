import type { ReactNode } from 'react'
import { getBrowserExtensionOrigins } from '@/lib/core/security/extension'
import { ExtensionShell } from '@/app/extension/shell'

interface ExtensionLayoutProps {
  children: ReactNode
}

export const metadata = { title: 'Sim', robots: { index: false, follow: false } }

/**
 * The compact chat surface. The browser extension frames it in its side panel, and the desktop
 * app's quick chat window opens it top-level, so it renders on deployments without the extension
 * too: with no extension origins the proxy's `frame-ancestors 'none'` keeps it unframeable.
 */
export default function ExtensionLayout({ children }: ExtensionLayoutProps) {
  return <ExtensionShell origins={getBrowserExtensionOrigins()}>{children}</ExtensionShell>
}
