import { join } from 'node:path'
import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import type { Point, Size } from 'electron'
import { app, BrowserWindow, screen, session } from 'electron'
import { attachLocalPageProtocol, localPageUrl } from '@/main/local-pages'
import { attachShellTheme } from '@/main/shell-theme'
import {
  CARD_WINDOW_DRAWS_SHADOW,
  cardWindowOptions,
  isShellWindowSender,
  passClicksAroundCard,
} from '@/main/shell-window'
import { fitBoundsToWorkArea } from '@/main/window'
import { createSecureWebPreferences } from '@/main/window-preferences'
import type { PillCommand, PillView } from '@/shared/meeting-pill'
import { CARD_SHADOW_ROOM } from '@/shared/shell'

const logger = createLogger('MeetingPill')

const PARTITION = 'meeting-pill'
const PAGE_URL = localPageUrl('meeting-pill.html')
/** How far from the corner it first appears; a window with room for the pill's shadow has it already. */
const MARGIN = CARD_WINDOW_DRAWS_SHADOW ? 0 : 16
const MAX_SIZE: Size = {
  width: 480 + 2 * CARD_SHADOW_ROOM.side,
  height: 320 + CARD_SHADOW_ROOM.top + CARD_SHADOW_ROOM.bottom,
}

const COMMANDS: Record<PillCommand, true> = {
  pause: true,
  resume: true,
  stop: true,
  open: true,
  dismiss: true,
  'keep-recording': true,
  'retry-me': true,
  'retry-others': true,
  'sign-in': true,
  'microphone-settings': true,
  'call-audio-settings': true,
  record: true,
  'not-now': true,
  'mute-app': true,
}

interface MeetingPillDeps {
  /** Where the person last left it, on whichever display that was. */
  position: { get: () => Point | undefined; set: (position: Point) => void }
  onCommand(command: PillCommand): void
}

/**
 * The recording's small floating panel, over every app and on every Space. It never takes focus:
 * clicking it leaves the person typing wherever they were.
 */
export class MeetingPill {
  private win: BrowserWindow | null = null
  private view: PillView | null = null
  private wanted = false
  private size: Size = { width: 0, height: 0 }

  constructor(private readonly deps: MeetingPillDeps) {}

  show(view: PillView): void {
    this.view = view
    this.wanted = true
    if (!this.win) this.win = this.open()
    else {
      this.win.webContents.send('pill:view', view)
      this.reveal()
    }
  }

  hide(): void {
    this.wanted = false
    this.win?.hide()
  }

  private open(): BrowserWindow {
    const ses = session.fromPartition(PARTITION)
    ses.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
    ses.setPermissionCheckHandler(() => false)
    attachLocalPageProtocol(ses)
    const win = new BrowserWindow({
      width: 1,
      height: 1,
      type: 'panel',
      frame: false,
      transparent: true,
      ...cardWindowOptions(),
      resizable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      focusable: false,
      acceptFirstMouse: true,
      show: false,
      title: 'Sim',
      webPreferences: createSecureWebPreferences(
        PARTITION,
        join(__dirname, 'meeting-pill-preload.cjs'),
        app.isPackaged
      ),
    })
    this.size = { width: 0, height: 0 }
    win.setAlwaysOnTop(true, 'floating')
    // Turning Sim into a background app for this would take its icon out of the Dock.
    win.setVisibleOnAllWorkspaces(true, {
      visibleOnFullScreen: true,
      skipTransformProcessType: true,
    })
    attachShellTheme(win)
    passClicksAroundCard(win, PAGE_URL)
    const place = () => this.place()
    screen.on('display-removed', place)
    screen.on('display-metrics-changed', place)
    win.on('closed', () => {
      screen.off('display-removed', place)
      screen.off('display-metrics-changed', place)
      if (this.win === win) this.win = null
    })
    let dragged = false
    // Only the person moves it somewhere worth remembering.
    win.on('will-move', () => {
      dragged = true
    })
    win.on('moved', () => {
      if (!dragged) return
      dragged = false
      const [x, y] = win.getPosition()
      this.deps.position.set({ x, y })
    })
    const { webContents } = win
    webContents.on('will-navigate', (event) => event.preventDefault())
    // Drawn again with the next thing there is to show.
    webContents.on('render-process-gone', () => win.destroy())
    webContents.ipc.handle('pill:get-view', (event) =>
      isShellWindowSender(win, PAGE_URL, event) ? this.view : null
    )
    webContents.ipc.on('pill:command', (event, command: unknown) => {
      if (!isShellWindowSender(win, PAGE_URL, event)) return
      if (typeof command === 'string' && Object.hasOwn(COMMANDS, command)) {
        this.deps.onCommand(command as PillCommand)
      }
    })
    webContents.ipc.on('pill:resize', (event, width: unknown, height: unknown) => {
      if (!isShellWindowSender(win, PAGE_URL, event)) return
      if (!Number.isInteger(width) || !Number.isInteger(height)) return
      this.size = {
        width: Math.min(Number(width), MAX_SIZE.width),
        height: Math.min(Number(height), MAX_SIZE.height),
      }
      this.place()
      this.reveal()
    })
    win.loadURL(PAGE_URL).catch((error: unknown) => {
      logger.error('Could not load the recording pill', { error: getErrorMessage(error) })
    })
    return win
  }

  private reveal(): void {
    // Nothing to see until the page has said how big it is.
    if (this.wanted && this.size.width > 0 && !this.win?.isVisible()) this.win?.showInactive()
  }

  /** Puts it where it was left, or in the corner of the screen in use, and wholly in sight. */
  private place(): void {
    const { win, size } = this
    if (!win || size.width === 0) return
    let position = this.deps.position.get()
    if (!position) {
      const { workArea } = screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
      position = {
        x: workArea.x + workArea.width - size.width - MARGIN,
        y: workArea.y + MARGIN,
      }
    }
    const bounds = { ...position, ...size }
    win.setBounds(fitBoundsToWorkArea(bounds, screen.getDisplayMatching(bounds).workArea))
  }
}
