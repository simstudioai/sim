import { createLogger } from '@sim/logger'
import type { WebContents } from 'electron'
import { app, BrowserWindow } from 'electron'
import { displayText } from '@/main/browser-agent/page-prompts'
import { showShellDialog } from '@/main/dialogs'
import { appLinkTarget, openExternalSafe } from '@/main/navigation'

const logger = createLogger('DesktopAppLinks')

let promptOpen = false

/**
 * Opens a link to another app (Zoom, Teams, Slack, a phone dialer) clicked in a
 * Sim window, after the user confirms the app by name — the same validated
 * {@link appLinkTarget} the agent browser uses. Nothing opens when no app
 * handles the scheme, and a prompt already on screen refuses further requests,
 * so a page cannot stack them.
 */
export async function openAppLinkWithConsent(
  rawUrl: string,
  contents: WebContents
): Promise<boolean> {
  const target = appLinkTarget(rawUrl)
  if (!target || promptOpen) return false
  let appName = ''
  try {
    appName = displayText(app.getApplicationNameForProtocol(target.url), 80)
  } catch {}
  if (!appName) {
    logger.warn('No app handles this link', { scheme: target.scheme })
    return false
  }
  promptOpen = true
  try {
    const parent = BrowserWindow.fromWebContents(contents)
    const options = {
      message: `Open ${appName}?`,
      detail: 'This link opens another app on your computer.',
      buttons: ['Open', 'Cancel'],
      defaultId: 1,
      cancelId: 1,
    }
    const { response } = await (parent
      ? showShellDialog(parent, options)
      : showShellDialog(options))
    if (response !== 0) return false
    return await openExternalSafe(target.url, false, { appLink: true })
  } finally {
    promptOpen = false
  }
}
