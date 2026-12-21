import { join } from 'node:path'
import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import type { WebContents, WebContentsView } from 'electron'
import { app, BrowserWindow, session } from 'electron'
import { attachLocalPageProtocol, localPageUrl } from '@/main/local-pages'
import { createSecureWebPreferences } from '@/main/window-preferences'
import {
  AGENT_CURSOR_CHANNEL,
  AGENT_CURSOR_FADE_MS,
  type AgentCursorTarget,
} from '@/shared/agent-cursor'

const logger = createLogger('AgentCursor')
const PARTITION = 'agent-cursor'
/** How long the cursor stays after the last action. Longer than most pauses between them. */
const LINGER_MS = 10_000

export interface AgentCursorDeps {
  /** The page the user can see and the window it sits in, or null when none is showing. */
  visiblePage: () => { window: BrowserWindow; view: WebContentsView } | null
}

/**
 * Shows the user where the agent acts in the browser. It is drawn in a click-through window over
 * the page, so the site can neither see nor cover it, and captures of the page never include it.
 * No action waits for it.
 */
export class AgentCursor {
  private overlay: { window: BrowserWindow; parent: BrowserWindow; loaded: Promise<void> } | null =
    null
  private timer: NodeJS.Timeout | undefined
  /** Drops a target that a newer one, or hiding, replaced while the page was loading. */
  private generation = 0
  private shown = false

  constructor(private readonly deps: AgentCursorDeps) {}

  /** Points at viewport coordinates of `contents`, in CSS pixels. Input to a page off screen shows nothing. */
  show(contents: WebContents, x: number, y: number, press: boolean): void {
    const page = this.visible(contents)
    if (!page) return
    // Showing a window can raise Sim over the app the user is in, so it waits until Sim is in front.
    if (!this.shown && !BrowserWindow.getFocusedWindow()) return
    const { window: parent, view } = page
    const overlay = this.open(parent)
    const generation = ++this.generation
    const zoom = contents.getZoomFactor()
    overlay.loaded
      .then(() => {
        if (generation !== this.generation || overlay.window.isDestroyed() || parent.isDestroyed())
          return
        if (!this.shown) {
          const content = parent.getContentBounds()
          const bounds = view.getBounds()
          overlay.window.setBounds({ ...bounds, x: content.x + bounds.x, y: content.y + bounds.y })
          overlay.window.showInactive()
          this.shown = true
        }
        this.send({ x: x * zoom, y: y * zoom, press })
      })
      .catch((error: unknown) => {
        // Closing a window that is still loading fails its load too.
        if (this.overlay !== overlay) return
        logger.warn('Could not show the agent cursor', { error: getErrorMessage(error) })
        this.dispose()
      })
    clearTimeout(this.timer)
    this.timer = setTimeout(() => this.hide(), LINGER_MS)
  }

  /** Steps aside while the agent types into the page on screen. */
  typing(contents: WebContents): void {
    if (this.visible(contents)) this.hide()
  }

  /** Fades out, as when the page moves, hides or changes. */
  hide(): void {
    this.generation++
    if (!this.overlay) return
    const fade = this.shown ? AGENT_CURSOR_FADE_MS : 0
    if (this.shown) this.send(null)
    this.shown = false
    clearTimeout(this.timer)
    this.timer = setTimeout(() => {
      if (this.overlay && !this.overlay.window.isDestroyed()) this.overlay.window.hide()
      // Its page costs a process, so a browser the agent has left does not keep one.
      this.timer = setTimeout(() => this.dispose(), LINGER_MS)
    }, fade)
  }

  dispose(): void {
    this.generation++
    this.shown = false
    clearTimeout(this.timer)
    const window = this.overlay?.window
    this.overlay = null
    if (window && !window.isDestroyed()) window.destroy()
  }

  private visible(contents: WebContents): ReturnType<AgentCursorDeps['visiblePage']> {
    const page = this.deps.visiblePage()
    return page?.view.webContents === contents ? page : null
  }

  private send(target: AgentCursorTarget): void {
    const window = this.overlay?.window
    if (window && !window.isDestroyed()) window.webContents.send(AGENT_CURSOR_CHANNEL, target)
  }

  private open(parent: BrowserWindow): NonNullable<AgentCursor['overlay']> {
    if (this.overlay?.parent === parent && !this.overlay.window.isDestroyed()) return this.overlay
    this.dispose()
    const ses = session.fromPartition(PARTITION)
    ses.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
    ses.setPermissionCheckHandler(() => false)
    attachLocalPageProtocol(ses)
    const window = new BrowserWindow({
      parent,
      frame: false,
      transparent: true,
      hasShadow: false,
      resizable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      focusable: false,
      skipTaskbar: true,
      show: false,
      title: 'Sim',
      webPreferences: createSecureWebPreferences(
        PARTITION,
        join(__dirname, 'agent-cursor-preload.cjs'),
        app.isPackaged
      ),
    })
    if (process.platform === 'win32') window.removeMenu()
    window.setIgnoreMouseEvents(true)
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    window.webContents.on('will-navigate', (event) => event.preventDefault())
    // Drawn again with the next action.
    window.webContents.on('render-process-gone', () => this.dispose())
    const loaded = window.loadURL(localPageUrl('agent-cursor.html'))
    // On Windows a child window does not move with its parent.
    const follow = () => this.hide()
    const close = () => this.dispose()
    parent.on('move', follow)
    parent.once('closed', close)
    window.on('closed', () => {
      parent.off('move', follow)
      parent.off('closed', close)
    })
    this.overlay = { window, parent, loaded }
    return this.overlay
  }
}
