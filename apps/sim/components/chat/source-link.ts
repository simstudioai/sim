import type { MouseEvent } from 'react'
import { focusRingOutsetClass } from '@sim/emcn'
import { openInBrowserPanel, shouldOpenInBrowserPanel } from '@/lib/browser-agent/open-in-panel'

/**
 * Hostname for an external http(s) link, used to fetch its favicon. Returns
 * null for relative, anchor, mailto, and unparsable hrefs so those keep the
 * plain text treatment.
 */
export function externalLinkHostname(href?: string): string | null {
  if (!href || !/^https?:\/\//i.test(href)) return null
  try {
    return new URL(href).hostname
  } catch {
    return null
  }
}

/** The site a link belongs to: its known site name, else its hostname without `www.`. */
export function linkSiteName(url: string, siteName?: string | null): string {
  return siteName?.trim() || (externalLinkHostname(url) ?? url).replace(/^www\./, '')
}

/**
 * A link in a reply. The prose stylesheet gives it the platform blue; inline text takes the outset
 * keyboard ring so it never sits on the glyphs.
 */
export const PROSE_LINK_CLASS = `rounded-sm ${focusRingOutsetClass}`

/**
 * In the desktop app, a plain click diverts into the embedded Sim browser
 * panel; modified clicks (Cmd/Ctrl/Shift/middle) keep the default behavior,
 * which the shell routes to the system browser. In a web browser this is a
 * no-op and the link opens a new tab as usual.
 */
export function handleExternalLinkClick(event: MouseEvent<HTMLAnchorElement>, href: string): void {
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return
  if (!shouldOpenInBrowserPanel(href)) return
  event.preventDefault()
  openInBrowserPanel(href)
}
