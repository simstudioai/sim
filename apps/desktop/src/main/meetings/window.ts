import { join } from 'node:path'
import type { BrowserWindow, IpcMainEvent, IpcMainInvokeEvent, WebContents } from 'electron'
import { screen } from 'electron'
import { createHostedPanel, type HostedPanelHost } from '@/main/hosted-panel'
import { meetingRoute, type MeetingTarget } from '@/main/meetings/client'
import { isAppOrigin } from '@/main/navigation'

const WIDTH = 400
const HEIGHT = 620
const MIN_WIDTH = 340
const MIN_HEIGHT = 400
const MARGIN = 16
/** How long a page being closed has to put away what it has not sent. */
const CLOSE_TIMEOUT_MS = 2_000

interface MeetingWindowDeps extends HostedPanelHost {
  origin: () => string
  docked: { get: () => boolean; set: (docked: boolean) => void }
  /** Opens a meeting's page in a full window. */
  openPage(route: string): void
  onAnswer(): void
  onShown(): void
  /** Its page, or a shortcut, hid it. */
  onHidden(): void
  /** It was closed other than by Sim exiting, as by its close button. */
  onClosed(): void
}

/**
 * The floating window of a meeting being recorded: a page of Sim's that can also control the
 * recording, as `window.simMeetingWindow`. Closing or reloading it never touches the recording.
 *
 * Its page holds the person's notes, and what they typed may not have reached Sim yet. That never
 * stops them from closing it: it is hidden instead, and goes on sending. Where the page itself has
 * to go, it goes without asking, since it keeps unsent notes on this Mac and sends them when the
 * meeting is next opened.
 */
export class MeetingWindow {
  private win: BrowserWindow | null = null
  private meeting: MeetingTarget | null = null

  constructor(private readonly deps: MeetingWindowDeps) {}

  get visible(): boolean {
    // macOS can still report on a window that was just destroyed, as they are when Sim exits.
    return this.win !== null && !this.win.isDestroyed() && this.win.isVisible()
  }

  webContents(): WebContents | null {
    return this.win?.webContents ?? null
  }

  open(meeting: MeetingTarget): void {
    const win = this.win
    if (win && this.meeting?.id === meeting.id) {
      win.show()
      return
    }
    this.meeting = meeting
    const target = win ?? this.create()
    void target.loadURL(`${this.deps.origin()}${meetingRoute(meeting)}/live`).catch(() => {})
    if (win) win.show()
  }

  hide(): void {
    this.win?.hide()
  }

  close(): void {
    const { win } = this
    this.win = null
    this.meeting = null
    if (!win || win.isDestroyed()) return
    win.hide()
    // Closed rather than destroyed, so that its page is told and can keep what it has not sent.
    const hung = setTimeout(() => {
      if (!win.isDestroyed()) win.destroy()
    }, CLOSE_TIMEOUT_MS)
    win.once('closed', () => clearTimeout(hung))
    win.close()
  }

  private create(): BrowserWindow {
    let closing = false
    const win = createHostedPanel(this.deps, {
      bounds: this.bounds(),
      minWidth: MIN_WIDTH,
      minHeight: MIN_HEIGHT,
      preloadPath: join(__dirname, 'meeting-window-preload.cjs'),
      onReady: (panel) => panel.show(),
      onClosed: () => {
        if (this.win === win) this.win = null
        if (!this.deps.windowPolicy.isExitCommitted()) this.deps.onClosed()
      },
      onLoadFailed: () => this.showPageInstead(win),
      onUnsavedLeave: (panel, event) => {
        const closedByPerson =
          closing && this.win === panel && !this.deps.windowPolicy.isExitCommitted()
        if (!closedByPerson) {
          event.preventDefault()
          return
        }
        closing = false
        panel.hide()
      },
    })
    this.win = win
    win.on('show', () => {
      if (this.visible) this.deps.onShown()
    })
    win.on('close', () => {
      closing = true
    })
    // Closing can hide it first, as on Windows; that is `onClosed`'s to answer.
    win.on('hide', () => {
      if (!closing && this.win === win) this.deps.onHidden()
    })
    const { webContents } = win
    // A Sim without this page has the meeting's own, which does everything but float.
    webContents.on('did-navigate', (_event, _url, status) => {
      if (status === 404) this.showPageInstead(win)
    })
    const mine = (event: IpcMainEvent | IpcMainInvokeEvent) =>
      event.senderFrame === webContents.mainFrame &&
      isAppOrigin(event.senderFrame?.url ?? '', this.deps.origin())
    webContents.ipc.on('meeting-window:minimize', (event) => {
      if (mine(event)) win.hide()
    })
    webContents.ipc.on('meeting-window:open-page', (event) => {
      if (mine(event)) this.showPageInstead(win)
    })
    webContents.ipc.handle('meeting-window:is-docked', (event) =>
      mine(event) ? this.deps.docked.get() : false
    )
    webContents.ipc.on('meeting-window:set-docked', (event, docked: unknown) => {
      if (!mine(event) || typeof docked !== 'boolean') return
      this.deps.docked.set(docked)
      win.setBounds(this.bounds(win))
    })
    webContents.ipc.on('meeting-window:answer-arrived', (event) => {
      if (mine(event)) this.deps.onAnswer()
    })
    return win
  }

  /** The right edge of the screen it is on, from top to bottom, or floating near it. */
  private bounds(win?: BrowserWindow): Electron.Rectangle {
    const { workArea } = win
      ? screen.getDisplayMatching(win.getBounds())
      : screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
    const { x, y, width, height } = workArea
    if (this.deps.docked.get()) return { x: x + width - WIDTH, y, width: WIDTH, height }
    const floating = Math.min(HEIGHT, height - 2 * MARGIN)
    return {
      x: x + width - WIDTH - MARGIN,
      y: y + height - floating - MARGIN,
      width: WIDTH,
      height: floating,
    }
  }

  /** Shows the meeting's page in Sim's main window, in place of this one. */
  private showPageInstead(win: BrowserWindow): void {
    const { meeting } = this
    if (this.win !== win || !meeting) return
    this.close()
    this.deps.openPage(meetingRoute(meeting))
  }
}
