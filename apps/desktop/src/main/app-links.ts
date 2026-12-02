import { createLogger } from '@sim/logger'
import { truncate } from '@sim/utils/string'
import type { WebContents } from 'electron'
import { app, BrowserWindow } from 'electron'
import { showShellDialog } from '@/main/dialogs'
import { appLinkTarget, openExternalSafe } from '@/main/navigation'

const logger = createLogger('DesktopAppLinks')

/** C0/C1 controls and bidi overrides: an app name must not reorder or hide the prompt text. */
const DISPLAY_NAME_CONTROLS = /[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g
const MAX_APP_NAME_LENGTH = 80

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
    appName = truncate(
      app
        .getApplicationNameForProtocol(target.url)
        .replace(DISPLAY_NAME_CONTROLS, ' ')
        .replace(/\s+/g, ' ')
        .trim(),
      MAX_APP_NAME_LENGTH
    )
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
      defaultId: 0,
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
