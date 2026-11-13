import { isBrowserAgentAvailable, openUrlInNewBrowserTab } from '@/lib/browser-agent/transport'
import { toast } from '@/lib/toast/sink'
import { resolveUrlBarInput } from '@/app/(product)/_lib/data/browser-page-issue'

/** Whether this window can open a desktop browser page: the desktop app with its browser enabled. */
export const canOpenPanelBrowser = isBrowserAgentAvailable

/**
 * Opens what the launcher's address bar holds as a browser tab in the chat's desktop browser
 * (docs/platform-brief.md L545): a URL as typed, anything else as a search, resolved as the
 * browser's own address bar resolves it.
 */
export function openPanelBrowser(scopeId: string, input: string) {
  const raw = input.trim()
  if (!raw) return
  void openUrlInNewBrowserTab(resolveUrlBarInput(raw), scopeId).catch(() => {
    toast.error('Could not open the page. Please try again.')
  })
}
