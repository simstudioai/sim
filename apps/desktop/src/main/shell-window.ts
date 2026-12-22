import type {
  BrowserWindow,
  BrowserWindowConstructorOptions,
  IpcMainEvent,
  IpcMainInvokeEvent,
} from 'electron'
import { app, screen } from 'electron'

/** Only the exact bundled top-level document may operate its own host window. */
export function isShellWindowSender(
  win: BrowserWindow,
  pageUrl: string,
  event: IpcMainEvent | IpcMainInvokeEvent
): boolean {
  return (
    !win.isDestroyed() &&
    event.sender === win.webContents &&
    event.senderFrame === win.webContents.mainFrame &&
    event.senderFrame?.url === pageUrl
  )
}

/**
 * A floating card's window on macOS: transparent and without the native shadow, which macOS would
 * draw as a square around the rounded card. The card draws the app's own shadow instead, in
 * `CARD_SHADOW_ROOM`. Elsewhere the window keeps its native frame and shadow.
 */
export const CARD_WINDOW_DRAWS_SHADOW = process.platform === 'darwin'

export function cardWindowOptions(): BrowserWindowConstructorOptions {
  return CARD_WINDOW_DRAWS_SHADOW
    ? { transparent: true, hasShadow: false, backgroundColor: '#00000000' }
    : {}
}

/** Lets clicks in the room around a card fall through to whatever is under the window. */
export function passClicksAroundCard(win: BrowserWindow, pageUrl: string): void {
  if (!CARD_WINDOW_DRAWS_SHADOW) return
  const passThrough = () => win.setIgnoreMouseEvents(true, { forward: true })
  passThrough()
  // Hidden with the pointer on it, it is shown again wherever the pointer then is.
  win.on('hide', passThrough)
  win.webContents.ipc.on('card:pointer-over', (event, over: unknown) => {
    if (!isShellWindowSender(win, pageUrl, event) || typeof over !== 'boolean') return
    win.setIgnoreMouseEvents(!over, { forward: true })
  })
}

/** Keeps compact native dialogs at their rendered content height, within the display. */
export function attachShellWindowSizing(
  win: BrowserWindow,
  pageUrl: string,
  width: number,
  onReady?: () => void
) {
  let ready = false
  win.webContents.ipc.on('shell:resize', (event, height: unknown) => {
    if (!isShellWindowSender(win, pageUrl, event)) return
    if (typeof height !== 'number' || !Number.isFinite(height)) return
    const available = screen.getDisplayMatching(win.getBounds()).workArea.height - 80
    const nextHeight = Math.min(Math.max(Math.ceil(height), 120), available)
    if (win.getContentSize()[1] !== nextHeight) win.setContentSize(width, nextHeight)
    if (!ready) {
      ready = true
      onReady?.()
    }
  })
}

/**
 * Raises a window above whatever app currently has the foreground, restoring it if minimized —
 * the user just finished something in the browser or relaunched Sim and expects it in front.
 * macOS activates the app (`steal` is macOS-only). Windows ignores focus requests from a
 * background process and only flashes the taskbar button, so a momentary always-on-top lift puts
 * the window in front first.
 */
export function bringWindowToFront(win: BrowserWindow): void {
  if (win.isMinimized()) win.restore()
  win.show()
  if (process.platform === 'win32') {
    win.setAlwaysOnTop(true)
    win.focus()
    win.setAlwaysOnTop(false)
    return
  }
  win.focus()
  app.focus({ steal: true })
}
