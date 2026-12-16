import { join } from 'node:path'
import type { BrowserWindow, IpcMainEvent, IpcMainInvokeEvent, WebContents } from 'electron'
import { screen } from 'electron'
import { createHostedPanel, type HostedPanelHost } from '@/main/hosted-panel'
import type { MeetingTarget } from '@/main/meetings/client'
import { isAppOrigin } from '@/main/navigation'

const WIDTH = 400
const HEIGHT = 620
const MIN_WIDTH = 340
const MIN_HEIGHT = 400
const MARGIN = 16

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
    void target.loadURL(`${this.deps.origin()}${this.route(meeting)}/live`).catch(() => {})
    if (win) win.show()
  }

  hide(): void {
    this.win?.hide()
  }

  close(): void {
    const { win } = this
    this.win = null
    this.meeting = null
    win?.destroy()
  }

  private route({ organizationId, id }: MeetingTarget): string {
    return `/o/${encodeURIComponent(organizationId)}/meetings/${encodeURIComponent(id)}`
  }

  private create(): BrowserWindow {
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
    })
    this.win = win
    win.on('show', () => {
      if (this.visible) this.deps.onShown()
    })
    let closing = false
    win.on('close', () => {
      closing = true
    })
    // The panel's own handler has asked by now; "Stay" leaves the unload unprevented.
    win.webContents.on('will-prevent-unload', (event) => {
      if (!event.defaultPrevented) closing = false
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
    this.deps.openPage(this.route(meeting))
  }
}
