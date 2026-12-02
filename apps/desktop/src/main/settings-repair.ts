import type { DesktopServerChangeResult } from '@sim/desktop-bridge'
import { createLogger } from '@sim/logger'
import type { BrowserWindow, MessageBoxOptions } from 'electron'
import { app, shell } from 'electron'
import type { ConfigStore, SettingsLoadProblem } from '@/main/config'
import { showShellDialog } from '@/main/dialogs'

const logger = createLogger('DesktopSettingsRepair')

const SESSION_ONLY =
  'Sim started with default settings. Changes you make now last only until Sim quits.'

interface SettingsRepairDeps {
  config: ConfigStore
  getWindow: () => BrowserWindow | null
  /** The server change flow: clears the deployment's local access, stores the origin, relaunches. */
  setOrigin: (origin: string) => Promise<DesktopServerChangeResult>
  defaultOrigin: string
}

function describeProblem(problem: SettingsLoadProblem): string {
  switch (problem.kind) {
    case 'read-error':
      return 'Sim could not open its settings file. It was left unchanged, and Sim will try again the next time it starts.'
    case 'unparseable':
      return 'The settings file is not valid settings JSON.'
    case 'invalid-origin':
      return 'The server URL in the settings file is not allowed. It must use HTTPS, or HTTP for localhost only.'
  }
}

/** What a reset does to the server, which is easy to miss for a self-hosted install. */
function describeReset(problem: SettingsLoadProblem, defaultOrigin: string): string {
  const server =
    problem.storedOrigin && problem.storedOrigin !== defaultOrigin
      ? `moves Sim from ${problem.storedOrigin} back to ${defaultOrigin}`
      : `points Sim at ${defaultOrigin}, so a self-hosted server must be entered again`
  return `Reset Settings keeps a copy of this file, ${server}, clears folder access and built-in browser sign-ins, and restarts Sim.`
}

/**
 * A rejected settings file leaves Sim on default settings, signed out, and
 * unable to save changes. Says so at launch. For a file that was read but is
 * unusable it offers the repair: Sim moves to the default server through the
 * same teardown a server change runs, because the file no longer says which
 * server the local folder access and browser sign-ins belong to, and the
 * store copies the rejected file aside before it rewrites it. A file that
 * could not be read at all may be fine, so it is only reported.
 */
export async function offerSettingsRepair(deps: SettingsRepairDeps): Promise<void> {
  const problem = deps.config.getLoadProblem()
  if (!problem) return
  const show = (prompt: MessageBoxOptions) => {
    // Quitting answers the prompt with its cancel button; an open prompt would otherwise hold the quit.
    const quit = new AbortController()
    const abort = () => quit.abort()
    app.once('before-quit', abort)
    const options = { ...prompt, signal: quit.signal }
    // A launch at login starts hidden; a sheet on a hidden window is never seen.
    const win = deps.getWindow()
    return (
      win?.isVisible() && !win.isMinimized()
        ? showShellDialog(win, options)
        : showShellDialog(options)
    ).finally(() => app.removeListener('before-quit', abort))
  }
  const message = `${describeProblem(problem)} ${SESSION_ONLY}`

  if (problem.kind === 'read-error') {
    const { response } = await show({
      type: 'warning',
      title: 'Sim could not read its settings',
      message,
      detail: deps.config.filePath,
      buttons: ['OK', 'Show File'],
      defaultId: 0,
      cancelId: 0,
    })
    if (response === 1) shell.showItemInFolder(deps.config.filePath)
    return
  }

  const { response } = await show({
    type: 'warning',
    title: 'Sim could not use its settings',
    message,
    detail: `${deps.config.filePath}\n\n${describeReset(problem, deps.defaultOrigin)}`,
    buttons: ['Not Now', 'Show File', 'Reset Settings'],
    defaultId: 0,
    cancelId: 0,
  })
  if (response === 1) {
    shell.showItemInFolder(deps.config.filePath)
    return
  }
  if (response !== 2) return

  const result = await deps.setOrigin(deps.defaultOrigin)
  if (!result.ok) {
    logger.error('Could not reset the rejected settings file', { error: result.error })
    await show({ type: 'error', message: 'Could not reset settings', detail: result.error })
  }
}
