import { join } from 'node:path'
import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import {
  app,
  BrowserWindow,
  type InputEvent,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
  screen,
  session,
} from 'electron'
import { hasRecentDiscreteInput, trackInputActivity } from '@/main/input-activity'
import { attachLocalPageProtocol, localPageUrl } from '@/main/local-pages'
import { attachShellTheme } from '@/main/shell-theme'
import { isShellWindowSender } from '@/main/shell-window'
import { createSecureWebPreferences } from '@/main/window-preferences'
import type {
  CredentialFieldBounds,
  CredentialFillStatus,
  CredentialPickerConfiguration,
  CredentialPromptResponse,
} from '@/shared/browser-credentials'

const logger = createLogger('CredentialPicker')
/** A prompt's width; a fill list takes its field's width within these bounds, like Chrome's. */
const PROMPT_WIDTH = 320
const FILL_MIN_WIDTH = 260
const FILL_MAX_WIDTH = 380
/** Gap between a prompt and the edge of the browser panel it sits in. */
const PROMPT_INSET = 8
/** How long an agent sign-in prompt is visible before a press on it counts. */
const PROMPT_INPUT_DELAY_MS = 700
/** The picker window's height bounds; its page reports the height it needs within them. */
const MIN_HEIGHT = 40
const MAX_HEIGHT = 420
/** A picker whose page never reports its size failed to load; it closes instead of staying hidden. */
const FIRST_SIZE_TIMEOUT_MS = 5_000
const PARTITION = 'credential-picker'

interface CredentialPickerOptions {
  parent: BrowserWindow
  anchor: CredentialFieldBounds
  configuration: CredentialPickerConfiguration
  /** Fills one account; only for the `fill` kind. */
  select?: (id: string) => Promise<CredentialFillStatus>
  /** Answers a `save` or `agent-sign-in` prompt. */
  respond?: (response: CredentialPromptResponse) => Promise<boolean>
  /** Opens Settings → Passwords. */
  manage?: () => void
  /** Reports the row the user highlighted, which Enter in the page fills. */
  highlighted?: (id: string | null) => void
  /** Where the window belongs after its parent moved, or null when it no longer belongs anywhere. */
  reposition?: () => CredentialFieldBounds | null
  closed: () => void
  /** Returns focus to the page after a dismissal; prompts never took it. */
  restoreFocus?: () => void
}

function isPromptResponse(
  value: unknown,
  configuration: CredentialPickerConfiguration
): value is CredentialPromptResponse {
  if (!value || typeof value !== 'object') return false
  const { action, id } = value as { action?: unknown; id?: unknown }
  if (action === 'dismiss') return true
  if (configuration.kind === 'save') return action === 'save' || action === 'never'
  if (configuration.kind !== 'agent-sign-in') return false
  return action === 'deny' || (action === 'allow' && id === configuration.account.id)
}

/**
 * A trusted, nonmodal emcn menu above the native page; website scripts cannot
 * cover its rows. It lists accounts to fill, and asks whether to save a login
 * or let the agent sign in with one.
 */
export class CredentialPicker {
  private readonly window: BrowserWindow
  private anchor: CredentialFieldBounds
  private configuration: CredentialPickerConfiguration
  private height = MAX_HEIGHT
  private wantsFocus = false
  private selecting = false

  constructor(private readonly options: CredentialPickerOptions) {
    this.anchor = options.anchor
    this.configuration = options.configuration
    const ses = session.fromPartition(PARTITION)
    ses.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
    ses.setPermissionCheckHandler(() => false)
    attachLocalPageProtocol(ses)
    const win = new BrowserWindow({
      parent: options.parent,
      width: PROMPT_WIDTH,
      height: this.height,
      useContentSize: true,
      frame: false,
      transparent: true,
      hasShadow: true,
      resizable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      show: false,
      title: options.configuration.kind === 'agent-sign-in' ? 'Agent sign-in' : 'Saved passwords',
      webPreferences: createSecureWebPreferences(
        PARTITION,
        join(__dirname, 'credential-picker-preload.cjs'),
        app.isPackaged
      ),
    })
    // Windows attaches the app menu to every window; its accelerators would act inside the picker.
    if (process.platform === 'win32') win.removeMenu()
    this.window = win
    const pageUrl = localPageUrl('credential-picker.html')
    attachShellTheme(win)
    trackInputActivity(win.webContents)
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    win.webContents.on('will-navigate', (event) => event.preventDefault())
    win.webContents.ipc.handle('credential-picker:configuration', (event) => {
      if (!isShellWindowSender(win, pageUrl, event)) throw new Error('Untrusted picker sender')
      return this.configuration
    })
    // A prompt the agent can raise must not take a click aimed at the page beneath it:
    // only a press that starts after the prompt has been visible a moment counts.
    let shownAt = Number.POSITIVE_INFINITY
    let pressedAt = 0
    win.webContents.on('input-event', (_event, input) => {
      if (['mouseDown', 'rawKeyDown', 'touchStart'].includes(input.type)) pressedAt = Date.now()
    })
    const deliberate = () =>
      options.configuration.kind !== 'agent-sign-in' || pressedAt - shownAt >= PROMPT_INPUT_DELAY_MS
    const trustedInput = (event: IpcMainInvokeEvent | IpcMainEvent) =>
      isShellWindowSender(win, pageUrl, event) &&
      hasRecentDiscreteInput(win.webContents) &&
      deliberate()
    win.webContents.ipc.handle('credential-picker:select', async (event, id: unknown) => {
      const configuration = this.configuration
      if (
        !trustedInput(event) ||
        this.selecting ||
        !options.select ||
        configuration.kind !== 'fill' ||
        typeof id !== 'string' ||
        !configuration.accounts.some((account) => account.id === id)
      )
        return 'failed'
      this.selecting = true
      try {
        return await options.select(id)
      } catch (error) {
        logger.warn('Saved password fill failed', { error: getErrorMessage(error) })
        return 'failed'
      } finally {
        this.selecting = false
      }
    })
    win.webContents.ipc.handle('credential-picker:respond', async (event, response: unknown) => {
      if (
        !trustedInput(event) ||
        this.selecting ||
        !options.respond ||
        !isPromptResponse(response, this.configuration)
      )
        return false
      this.selecting = true
      try {
        return await options.respond(response)
      } catch (error) {
        logger.warn('Saved password prompt failed', { error: getErrorMessage(error) })
        return false
      } finally {
        this.selecting = false
      }
    })
    win.webContents.ipc.on('credential-picker:manage', (event) => {
      if (!trustedInput(event) || !options.manage) return
      this.close()
      options.manage()
    })
    win.webContents.ipc.on('credential-picker:highlight', (event, id: unknown) => {
      const configuration = this.configuration
      if (!isShellWindowSender(win, pageUrl, event) || configuration.kind !== 'fill') return
      if (id === null || configuration.accounts.some((account) => account.id === id))
        options.highlighted?.(id as string | null)
    })
    win.webContents.ipc.on('credential-picker:dismiss', (event) => {
      if (!isShellWindowSender(win, pageUrl, event)) return
      const restoreFocus = win.isFocused()
      this.close()
      if (restoreFocus) options.restoreFocus?.()
    })
    win.webContents.ipc.on('credential-picker:resize', (event, height: unknown) => {
      if (
        !isShellWindowSender(win, pageUrl, event) ||
        typeof height !== 'number' ||
        !Number.isFinite(height)
      )
        return
      clearTimeout(timeout)
      this.height = Math.min(MAX_HEIGHT, Math.max(MIN_HEIGHT, Math.ceil(height)))
      this.position(this.anchor)
      if (!win.isVisible()) {
        if (this.wantsFocus) win.show()
        else win.showInactive()
        shownAt = Date.now()
      }
      if (this.wantsFocus) win.focus()
    })
    const close = () => this.close()
    const follow = () => this.follow()
    options.parent.on('move', follow)
    options.parent.on('resize', follow)
    options.parent.on('hide', close)
    options.parent.on('minimize', close)
    options.parent.on('closed', close)
    const parentInput = (_event: Electron.Event, input: InputEvent) => {
      if (['mouseDown', 'rawKeyDown', 'keyDown', 'touchStart'].includes(input.type)) this.close()
    }
    const windowFocused = (_event: Electron.Event, focused: BrowserWindow) => {
      if (focused !== options.parent && focused !== win) this.close()
    }
    options.parent.webContents.on('input-event', parentInput)
    app.on('browser-window-focus', windowFocused)
    app.on('did-resign-active', close)
    win.on('blur', close)
    const timeout = setTimeout(close, FIRST_SIZE_TIMEOUT_MS)
    win.on('closed', () => {
      clearTimeout(timeout)
      options.parent.removeListener('move', follow)
      options.parent.removeListener('resize', follow)
      options.parent.removeListener('hide', close)
      options.parent.removeListener('minimize', close)
      options.parent.removeListener('closed', close)
      options.parent.webContents.removeListener('input-event', parentInput)
      app.removeListener('browser-window-focus', windowFocused)
      app.removeListener('did-resign-active', close)
      options.closed()
    })
    void win.loadURL(pageUrl).catch((error) => {
      logger.warn('Could not open saved password picker', { error: getErrorMessage(error) })
      close()
    })
  }

  position(anchor: CredentialFieldBounds): void {
    if (this.window.isDestroyed()) return
    this.anchor = anchor
    const area = screen.getDisplayMatching({
      ...anchor,
      x: Math.round(anchor.x),
      y: Math.round(anchor.y),
      width: Math.ceil(anchor.width),
      height: Math.ceil(anchor.height),
    }).workArea
    const below = anchor.y + anchor.height + 4
    const y = below + this.height <= area.y + area.height ? below : anchor.y - this.height - 4
    // A fill list hangs from its field at its width; a prompt sits in the panel's top-right corner.
    const fill = this.configuration.kind === 'fill'
    const width = fill
      ? Math.round(Math.min(FILL_MAX_WIDTH, Math.max(FILL_MIN_WIDTH, anchor.width)))
      : PROMPT_WIDTH
    const x = fill ? anchor.x : anchor.x + anchor.width - width - PROMPT_INSET
    this.window.setBounds({
      x: Math.round(Math.max(area.x, Math.min(x, area.x + area.width - width))),
      y: Math.round(Math.max(area.y, Math.min(y, area.y + area.height - this.height))),
      width,
      height: this.height,
    })
  }

  /** Replaces what the window shows, such as the fill list narrowed by typing. */
  update(configuration: CredentialPickerConfiguration): void {
    this.configuration = configuration
    if (!this.window.isDestroyed()) {
      this.window.webContents.send('credential-picker:configuration-changed', configuration)
    }
  }

  /** Moves to where the window now belongs, or closes when that is nowhere. */
  follow(): void {
    const anchor = this.options.reposition?.()
    if (anchor) this.position(anchor)
    else this.close()
  }

  /** Moves the highlight for an Arrow key the user pressed in the page's field. */
  navigate(step: 1 | -1): void {
    if (!this.window.isDestroyed()) this.window.webContents.send('credential-picker:navigate', step)
  }

  focus(): void {
    this.wantsFocus = true
    if (!this.window.isDestroyed() && this.window.isVisible()) this.window.focus()
  }

  close(): void {
    if (!this.window.isDestroyed()) this.window.destroy()
  }
}
