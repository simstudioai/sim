import type { BrowserWindow, MessageBoxOptions, MessageBoxReturnValue } from 'electron'
import { app } from 'electron'
import { showShellDialog } from '@/main/dialogs'

/**
 * Shows a shell dialog over `win` only while the user can see it: a sheet on a hidden or
 * minimized window (a launch at login starts hidden) is a prompt nobody sees, so otherwise
 * it stands alone. `dismissOnQuit` answers the prompt with its cancel button when the app
 * starts quitting, so an open prompt never holds the quit; a prompt shown from inside
 * `before-quit` must leave it off.
 */
export async function showShellDialogOver(
  win: BrowserWindow | null,
  options: MessageBoxOptions,
  { dismissOnQuit = false }: { dismissOnQuit?: boolean } = {}
): Promise<MessageBoxReturnValue> {
  const parent = win?.isVisible() && !win.isMinimized() ? win : null
  const show = (prompt: MessageBoxOptions) =>
    parent ? showShellDialog(parent, prompt) : showShellDialog(prompt)
  if (!dismissOnQuit) return show(options)
  const quit = new AbortController()
  const abort = () => quit.abort()
  app.once('before-quit', abort)
  try {
    return await show({ ...options, signal: quit.signal })
  } finally {
    app.removeListener('before-quit', abort)
  }
}
