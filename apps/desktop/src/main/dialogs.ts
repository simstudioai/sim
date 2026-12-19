import { join } from 'node:path'
import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import type { MessageBoxOptions, MessageBoxReturnValue } from 'electron'
import { app, BrowserWindow, dialog, nativeTheme, session } from 'electron'
import { attachLocalPageProtocol, localPageUrl } from '@/main/local-pages'
import { attachShellTheme, backgroundColorFor, getShellTheme } from '@/main/shell-theme'
import {
  attachShellWindowSizing,
  CARD_WINDOW_DRAWS_SHADOW,
  cardWindowOptions,
  isShellWindowSender,
  passClicksAroundCard,
} from '@/main/shell-window'
import { createSecureWebPreferences } from '@/main/window-preferences'
import { CARD_SHADOW_ROOM, type ShellDialogConfiguration } from '@/shared/shell'

const logger = createLogger('DesktopDialogs')
const DIALOG_WIDTH = 440
const WINDOW_WIDTH = DIALOG_WIDTH + (CARD_WINDOW_DRAWS_SHADOW ? 2 * CARD_SHADOW_ROOM.side : 0)
const DIALOG_PARTITION = 'shell-dialogs'

interface ShellDialogOptions extends MessageBoxOptions {
  primaryVariant?: ShellDialogConfiguration['primaryVariant']
  /** Shows over whatever app is in front, full-screen ones included, without bringing Sim forward. */
  floating?: boolean
  /** A button that does something and leaves the dialog open. */
  staysOpen?: { button: number; pressedLabel: string; onPress: () => void }
}

export function showShellDialog(options: ShellDialogOptions): Promise<MessageBoxReturnValue>
export function showShellDialog(
  parent: BrowserWindow,
  options: ShellDialogOptions
): Promise<MessageBoxReturnValue>
/**
 * Presents app-owned messages in an isolated bundled EMCN window. The OS dialog
 * is the last-resort fallback if this recovery renderer itself cannot load.
 */
export function showShellDialog(
  parentOrOptions: BrowserWindow | ShellDialogOptions,
  suppliedOptions?: ShellDialogOptions
): Promise<MessageBoxReturnValue> {
  const parent = suppliedOptions ? (parentOrOptions as BrowserWindow) : undefined
  const options = suppliedOptions ?? (parentOrOptions as ShellDialogOptions)
  const buttons = options.buttons?.length ? options.buttons : ['OK']
  const cancelId =
    options.cancelId ??
    Math.max(
      0,
      buttons.findIndex((label) => /^(cancel|no|close|ok)$/i.test(label))
    )
  const configuration: ShellDialogConfiguration = {
    title: options.title ?? options.message,
    text: [options.title ? options.message : '', options.detail].filter(Boolean).join('\n\n'),
    buttons,
    defaultId: options.defaultId ?? 0,
    cancelId,
    primaryVariant: options.primaryVariant ?? 'primary',
    ...(options.staysOpen
      ? {
          staysOpen: {
            button: options.staysOpen.button,
            pressedLabel: options.staysOpen.pressedLabel,
          },
        }
      : {}),
    ...(options.checkboxLabel ? { checkboxLabel: options.checkboxLabel } : {}),
  }
  const cancelled = { response: cancelId, checkboxChecked: false }
  if (options.signal?.aborted) return Promise.resolve(cancelled)

  return new Promise((resolve, reject) => {
    const ses = session.fromPartition(DIALOG_PARTITION)
    ses.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
    ses.setPermissionCheckHandler(() => false)
    attachLocalPageProtocol(ses)
    const win = new BrowserWindow({
      width: WINDOW_WIDTH,
      height: 240,
      useContentSize: true,
      frame: false,
      resizable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      show: false,
      title: configuration.title,
      backgroundColor: backgroundColorFor(getShellTheme(), nativeTheme.shouldUseDarkColors),
      ...cardWindowOptions(),
      ...(parent && !parent.isDestroyed() ? { parent, modal: true } : {}),
      ...(options.floating && process.platform === 'darwin' ? { type: 'panel' } : {}),
      alwaysOnTop: options.floating ?? false,
      webPreferences: createSecureWebPreferences(
        DIALOG_PARTITION,
        join(__dirname, 'shell-preload.cjs'),
        app.isPackaged
      ),
    })
    // Windows attaches the app menu to every window; its accelerators would
    // otherwise act on (and close) this sheet behind the page's back.
    if (process.platform === 'win32') win.removeMenu()
    const pageUrl = localPageUrl('dialog.html')
    attachShellTheme(win)
    passClicksAroundCard(win, pageUrl)
    let settled = false
    const finish = (response: number, checkboxChecked = false) => {
      if (settled) return
      settled = true
      options.signal?.removeEventListener('abort', abort)
      clearTimeout(loadTimeout)
      if (!win.isDestroyed()) win.destroy()
      resolve({ response, checkboxChecked })
    }
    /** Whether the button leaves the dialog open, having done what it does. */
    const press = (response: number): boolean => {
      if (response !== options.staysOpen?.button) return false
      options.staysOpen.onPress()
      return true
    }
    const abort = () => finish(cancelId)
    const fallback = () => {
      if (settled) return
      settled = true
      options.signal?.removeEventListener('abort', abort)
      clearTimeout(loadTimeout)
      if (!win.isDestroyed()) win.destroy()
      const ask = async (): Promise<MessageBoxReturnValue> => {
        const result = await (parent && !parent.isDestroyed()
          ? dialog.showMessageBox(parent, options)
          : dialog.showMessageBox(options))
        if (!press(result.response)) return result
        // The caller gave up on it while it was open.
        return options.signal?.aborted ? { response: cancelId, checkboxChecked: false } : ask()
      }
      ask().then(resolve, reject)
    }
    const loadTimeout = setTimeout(fallback, 10_000)
    options.signal?.addEventListener('abort', abort, { once: true })
    win.on('closed', abort)
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    win.webContents.on('will-navigate', (event) => event.preventDefault())
    win.webContents.on('will-redirect', (event) => event.preventDefault())
    win.webContents.on('render-process-gone', fallback)
    win.webContents.on('did-fail-load', (_event, code, _description, _url, isMainFrame) => {
      if (isMainFrame && code !== -3) fallback()
    })
    win.webContents.on('before-input-event', (event, input) => {
      if (input.type === 'keyDown' && input.key === 'Escape') {
        event.preventDefault()
        abort()
      }
    })
    win.webContents.ipc.handle('shell:configuration', (event) => {
      if (!isShellWindowSender(win, pageUrl, event)) throw new Error('Untrusted dialog sender')
      return configuration
    })
    win.webContents.ipc.on('shell:respond', (event, response: unknown, checked: unknown) => {
      if (!isShellWindowSender(win, pageUrl, event)) return
      if (typeof response !== 'number' || !Number.isInteger(response) || !buttons[response]) return
      if (!press(response)) finish(response, checked === true)
    })
    attachShellWindowSizing(win, pageUrl, WINDOW_WIDTH, () => {
      if (settled) return
      clearTimeout(loadTimeout)
      win.show()
    })
    void win.loadURL(pageUrl).catch((error) => {
      logger.error('Could not load a bundled dialog', { error: getErrorMessage(error) })
      fallback()
    })
  })
}
