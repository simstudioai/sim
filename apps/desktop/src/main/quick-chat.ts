import type { QuickChatShortcut } from '@sim/desktop-bridge'
import type { BrowserWindow, WebContents } from 'electron'
import { screen } from 'electron'
import { GlobalShortcut } from '@/main/global-shortcut'
import { createHostedPanel, type HostedPanelHost } from '@/main/hosted-panel'

const WIDTH = 440
const HEIGHT = 620
const MIN_WIDTH = 360
const MIN_HEIGHT = 420

export interface QuickChatDeps extends HostedPanelHost {
  /** False while account data is being torn down or cannot be stored; the window holds a signed-in page. */
  isAvailable: () => boolean
  /** The compact chat URL to open, scoped to where the user last was. */
  startUrl: () => string
}

export interface QuickChat {
  /** Shows and focuses the window, creating it on first use, or hides it when it already has focus. */
  toggle(): void
  /** Destroys the window and its page state; the next toggle starts a fresh chat. */
  close(): void
  /** Replaces the global shortcut, or removes it with null. */
  bindShortcut(shortcut: QuickChatShortcut | null): void
  /** False while another app holds the shortcut, so pressing it never reaches Sim. */
  isShortcutAvailable(): boolean
  /** The open window's page, for checks that must see every app page before a relaunch. */
  webContents(): WebContents | null
}

/**
 * A small chat window that floats above every other app until the user closes it, toggled by a
 * global shortcut. It loads the web app's compact chat surface with no preload: the page is a
 * plain client of the app origin, so it reports no device capabilities and the agent never
 * drives the browser, terminal, or apps from a window that sits on top of them. "Open in Sim"
 * hands the chat to a full window, where those capabilities live.
 */
export function createQuickChat(deps: QuickChatDeps): QuickChat {
  let win: BrowserWindow | null = null
  let loadFailed = false

  const reveal = (target: BrowserWindow) => {
    if (loadFailed) {
      loadFailed = false
      target.webContents.reload()
    }
    target.show()
    target.focus()
  }

  const open = (): BrowserWindow => {
    loadFailed = false
    const { workArea } = screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
    const created = createHostedPanel(deps, {
      bounds: {
        width: WIDTH,
        height: HEIGHT,
        x: Math.round(workArea.x + (workArea.width - WIDTH) / 2),
        y: Math.round(workArea.y + (workArea.height - HEIGHT) / 2),
      },
      minWidth: MIN_WIDTH,
      minHeight: MIN_HEIGHT,
      preloadPath: null,
      onReady: reveal,
      onClosed: () => {
        if (win === created) win = null
      },
      onLoadFailed: () => {
        loadFailed = true
      },
    })
    void created.loadURL(deps.startUrl()).catch(() => {})
    return created
  }

  const toggle = () => {
    if (!win || win.isDestroyed()) {
      if (deps.isAvailable()) win = open()
      return
    }
    if (win.isVisible() && win.isFocused()) win.hide()
    else reveal(win)
  }
  const shortcut = new GlobalShortcut('quick chat', toggle)

  return {
    toggle,
    close() {
      if (win && !win.isDestroyed()) win.destroy()
      win = null
    },
    bindShortcut: (next) => shortcut.bind(next),
    isShortcutAvailable: () => shortcut.isAvailable(),
    webContents: () => (win && !win.isDestroyed() ? win.webContents : null),
  }
}
