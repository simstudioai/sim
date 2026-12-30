import { join } from 'node:path'
import { createLogger } from '@sim/logger'
import { truncate } from '@sim/utils/string'
import type { MenuItemConstructorOptions, NativeImage } from 'electron'
import { app, Menu, nativeImage, nativeTheme, session, Tray } from 'electron'
import { newChatRoute } from '@/main/app-routes'
import { channelForOrigin } from '@/main/config'
import { CHANNEL_IDENTITIES, type DesktopChannel } from '@/shared/channel-identity'

const logger = createLogger('DesktopTray')

/**
 * Chat status dot colors: yellow while a stream runs, then web's `--selection` blue (per menu
 * appearance) once finished but not yet seen. A native menu cannot animate the sidebar's loading ring.
 */
const DOT_COLORS = {
  active: { r: 0xea, g: 0xb3, b: 0x08 },
  'unread-light': { r: 0x00, g: 0x66, b: 0xcc },
  'unread-dark': { r: 0x8a, g: 0xbe, b: 0xff },
} as const
type DotKind = keyof typeof DOT_COLORS

/** Chats shown inline at the top of the menu. */
const RECENT_CHATS_INLINE = 5
/** Total chats kept (inline + the "More" hover submenu). */
const RECENT_CHATS_TOTAL = 30
// Generous: refreshes are detached from the native menu, so a slow dev-server
// compile only delays the next cached recents update.
const CHATS_FETCH_TIMEOUT_MS = 5000
const CHATS_REFRESH_INTERVAL_MS = 60_000
const TRAY_ICON_SCALE_FACTOR = 2
const TRAY_SUBSCRIPT_WIDTH = 5
const TRAY_SUBSCRIPT_HEIGHT = 7
const TRAY_SUBSCRIPT_STROKE_WIDTH = 1.1
const TRAY_SUBSCRIPT_SUPERSAMPLE = 4
/** Notification-area icon edge (DIP) and the display scales Windows commonly runs at. */
const WINDOWS_TRAY_ICON_SIZE = 16
const WINDOWS_TRAY_SCALE_FACTORS = [1.25, 1.5, 2] as const

type TrayEnvironmentMarker = 'L' | 'D' | 'S'
type GlyphPoint = { x: number; y: number }
type GlyphSegment = readonly [GlyphPoint, GlyphPoint]

function segmentsFromPoints(points: GlyphPoint[]): GlyphSegment[] {
  return points.slice(1).map((point, index) => [points[index], point] as const)
}

function cubicBezier(
  start: GlyphPoint,
  control1: GlyphPoint,
  control2: GlyphPoint,
  end: GlyphPoint,
  steps = 10
): GlyphSegment[] {
  const points = Array.from({ length: steps + 1 }, (_, index) => {
    const t = index / steps
    const inverse = 1 - t
    return {
      x:
        inverse ** 3 * start.x +
        3 * inverse ** 2 * t * control1.x +
        3 * inverse * t ** 2 * control2.x +
        t ** 3 * end.x,
      y:
        inverse ** 3 * start.y +
        3 * inverse ** 2 * t * control1.y +
        3 * inverse * t ** 2 * control2.y +
        t ** 3 * end.y,
    }
  })
  return segmentsFromPoints(points)
}

function traySubscriptSegments(marker: TrayEnvironmentMarker): GlyphSegment[] {
  if (marker === 'L') {
    return [
      [
        { x: 0.65, y: 0.55 },
        { x: 0.65, y: 6.4 },
      ],
      [
        { x: 0.65, y: 6.4 },
        { x: 4.4, y: 6.4 },
      ],
    ]
  }
  if (marker === 'D') {
    return [
      [
        { x: 0.65, y: 0.55 },
        { x: 0.65, y: 6.45 },
      ],
      ...cubicBezier(
        { x: 0.65, y: 0.55 },
        { x: 3.15, y: 0.55 },
        { x: 4.4, y: 1.55 },
        { x: 4.4, y: 3.5 },
        12
      ),
      ...cubicBezier(
        { x: 4.4, y: 3.5 },
        { x: 4.4, y: 5.45 },
        { x: 3.15, y: 6.45 },
        { x: 0.65, y: 6.45 },
        12
      ),
    ]
  }
  return [
    ...cubicBezier(
      { x: 4.4, y: 1.05 },
      { x: 3.3, y: 0.25 },
      { x: 0.6, y: 0.3 },
      { x: 0.6, y: 2.25 }
    ),
    ...cubicBezier(
      { x: 0.6, y: 2.25 },
      { x: 0.6, y: 3.4 },
      { x: 4.4, y: 3.15 },
      { x: 4.4, y: 4.65 }
    ),
    ...cubicBezier(
      { x: 4.4, y: 4.65 },
      { x: 4.4, y: 6.75 },
      { x: 1.45, y: 6.75 },
      { x: 0.55, y: 5.85 }
    ),
  ]
}

function distanceToSegment(point: GlyphPoint, [start, end]: GlyphSegment): number {
  const dx = end.x - start.x
  const dy = end.y - start.y
  const lengthSquared = dx * dx + dy * dy
  const projection =
    lengthSquared === 0
      ? 0
      : Math.max(
          0,
          Math.min(1, ((point.x - start.x) * dx + (point.y - start.y) * dy) / lengthSquared)
        )
  return Math.hypot(point.x - (start.x + projection * dx), point.y - (start.y + projection * dy))
}

function trayEnvironmentMarker(channel: DesktopChannel): TrayEnvironmentMarker | null {
  switch (channel) {
    case 'local':
      return 'L'
    case 'dev':
      return 'D'
    case 'staging':
      return 'S'
    default:
      return null
  }
}

/**
 * Adds a compact lower-right environment letter to the monochrome status
 * icon. The glyph is drawn as a supersampled vector stroke so its curves match
 * the smooth Sim mark at menu-bar scale; template rendering lets macOS tint
 * both parts together.
 */
function addTrayEnvironmentSubscript(
  source: NativeImage,
  marker: TrayEnvironmentMarker
): NativeImage {
  const sourceSize = source.getSize()
  const sourceWidth = sourceSize.width * TRAY_ICON_SCALE_FACTOR
  const sourceHeight = sourceSize.height * TRAY_ICON_SCALE_FACTOR
  const sourceBitmap = source.toBitmap({ scaleFactor: TRAY_ICON_SCALE_FACTOR })
  const targetLogicalWidth = sourceSize.width + TRAY_SUBSCRIPT_WIDTH + 1
  const targetWidth = targetLogicalWidth * TRAY_ICON_SCALE_FACTOR
  const targetBitmap = Buffer.alloc(targetWidth * sourceHeight * 4)

  for (let y = 0; y < sourceHeight; y++) {
    sourceBitmap.copy(
      targetBitmap,
      y * targetWidth * 4,
      y * sourceWidth * 4,
      (y + 1) * sourceWidth * 4
    )
  }

  const glyphX = (sourceSize.width + 1) * TRAY_ICON_SCALE_FACTOR
  const glyphY = (sourceSize.height - TRAY_SUBSCRIPT_HEIGHT) * TRAY_ICON_SCALE_FACTOR
  const segments = traySubscriptSegments(marker)
  const sampleCount = TRAY_SUBSCRIPT_SUPERSAMPLE ** 2
  for (let y = glyphY; y < sourceHeight; y++) {
    for (let x = glyphX; x < targetWidth; x++) {
      let coveredSamples = 0
      for (let sampleY = 0; sampleY < TRAY_SUBSCRIPT_SUPERSAMPLE; sampleY++) {
        for (let sampleX = 0; sampleX < TRAY_SUBSCRIPT_SUPERSAMPLE; sampleX++) {
          const point = {
            x: (x - glyphX + (sampleX + 0.5) / TRAY_SUBSCRIPT_SUPERSAMPLE) / TRAY_ICON_SCALE_FACTOR,
            y: (y - glyphY + (sampleY + 0.5) / TRAY_SUBSCRIPT_SUPERSAMPLE) / TRAY_ICON_SCALE_FACTOR,
          }
          if (
            segments.some(
              (segment) => distanceToSegment(point, segment) <= TRAY_SUBSCRIPT_STROKE_WIDTH / 2
            )
          ) {
            coveredSamples++
          }
        }
      }
      const offset = (y * targetWidth + x) * 4
      targetBitmap[offset + 3] = Math.round((coveredSamples / sampleCount) * 255)
    }
  }

  return nativeImage.createFromBitmap(targetBitmap, {
    width: targetWidth,
    height: sourceHeight,
    scaleFactor: TRAY_ICON_SCALE_FACTOR,
  })
}
const CHATS_API_PATH = '/api/copilot/chats'

/**
 * Chat status for the menu dot, mirroring the sidebar's semantics:
 * `active` (yellow) = a stream is running; `unread` (green) = finished after
 * the user last saw the chat.
 */
type RecentChatStatus = 'active' | 'unread' | 'none'

export interface RecentChat {
  id: string
  title: string
  workspaceId: string
  status: RecentChatStatus
}

function deriveChatStatus(chat: {
  activeStreamId?: unknown
  lastSeenAt?: unknown
  updatedAt?: unknown
}): RecentChatStatus {
  if (typeof chat.activeStreamId === 'string' && chat.activeStreamId) {
    return 'active'
  }
  const updatedAt = typeof chat.updatedAt === 'string' ? Date.parse(chat.updatedAt) : Number.NaN
  if (Number.isNaN(updatedAt)) {
    return 'none'
  }
  if (chat.lastSeenAt === null || chat.lastSeenAt === undefined) {
    return 'unread'
  }
  const lastSeenAt = typeof chat.lastSeenAt === 'string' ? Date.parse(chat.lastSeenAt) : Number.NaN
  if (Number.isNaN(lastSeenAt)) {
    return 'none'
  }
  return updatedAt > lastSeenAt ? 'unread' : 'none'
}

/**
 * Extracts tray-usable chats from the /api/copilot/chats response. Chats
 * without a workspace id are dropped — the deep link needs one — and the
 * response is already sorted by recency server-side.
 */
export function parseRecentChats(
  payload: unknown,
  limit: number = RECENT_CHATS_TOTAL
): RecentChat[] {
  if (typeof payload !== 'object' || payload === null) {
    return []
  }
  const chats = (payload as { chats?: unknown }).chats
  if (!Array.isArray(chats)) {
    return []
  }
  const result: RecentChat[] = []
  for (const chat of chats) {
    if (result.length >= limit) {
      break
    }
    if (typeof chat !== 'object' || chat === null) {
      continue
    }
    const { id, title, workspaceId } = chat as {
      id?: unknown
      title?: unknown
      workspaceId?: unknown
    }
    if (typeof id !== 'string' || !id || typeof workspaceId !== 'string' || !workspaceId) {
      continue
    }
    result.push({
      id,
      title: typeof title === 'string' && title.trim() ? title.trim() : 'Untitled chat',
      workspaceId,
      status: deriveChatStatus(chat as Record<string, unknown>),
    })
  }
  return result
}

/**
 * Renders a small filled circle as a menu-item icon (menus can't color text,
 * so the sidebar's status dot becomes a NativeImage). Drawn at 2x with a 1px
 * anti-aliased edge; BGRA premultiplied, as createFromBitmap expects.
 */
function createDotImage(color: { r: number; g: number; b: number }): NativeImage {
  const scaleFactor = 2
  const size = 6 * scaleFactor
  const buffer = Buffer.alloc(size * size * 4)
  const center = (size - 1) / 2
  const radius = size / 2
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const alpha = Math.max(0, Math.min(1, radius - Math.hypot(x - center, y - center)))
      const i = (y * size + x) * 4
      buffer[i] = Math.round(color.b * alpha)
      buffer[i + 1] = Math.round(color.g * alpha)
      buffer[i + 2] = Math.round(color.r * alpha)
      buffer[i + 3] = Math.round(255 * alpha)
    }
  }
  return nativeImage.createFromBitmap(buffer, { width: size, height: size, scaleFactor })
}

const dotImages = new Map<DotKind, NativeImage>()

function statusDotImage(status: RecentChatStatus): NativeImage | undefined {
  if (status === 'none') {
    return undefined
  }
  const kind: DotKind =
    status === 'active'
      ? 'active'
      : nativeTheme.shouldUseDarkColors
        ? 'unread-dark'
        : 'unread-light'
  let image = dotImages.get(kind)
  if (!image) {
    image = createDotImage(DOT_COLORS[kind])
    dotImages.set(kind, image)
  }
  return image
}

function chatRoute(chat: RecentChat): string {
  return `/workspace/${chat.workspaceId}/chat/${chat.id}`
}

export interface TrayDeps {
  partition: () => string
  appOrigin: () => string
  lastRoute: () => string | undefined
  openMainWindow: (route?: string) => void
  openQuickChat: () => void
  /** What there is to show and do about a meeting, where this Mac can record one. */
  meeting?: { trayItems: () => MenuItemConstructorOptions[]; trayTitle: () => string }
  /** Injectable for platform-specific tray tests. */
  platform?: NodeJS.Platform
}

function chatMenuItem(chat: RecentChat, deps: TrayDeps): MenuItemConstructorOptions {
  const icon = statusDotImage(chat.status)
  const statusLabel =
    chat.status === 'active' ? 'running' : chat.status === 'unread' ? 'unread' : ''
  const label = truncate(chat.title, 57, '…')
  return {
    label,
    accessibilityLabel: statusLabel ? `${label}, ${statusLabel}` : label,
    ...(icon ? { icon } : {}),
    click: () => deps.openMainWindow(chatRoute(chat)),
  }
}

/**
 * Menu shape (modeled on ChatGPT's status item): a Recent section with the
 * newest chats inline and the rest under a "More" hover submenu, then New
 * Chat / Open Sim grouped together, then Quit in its own section.
 */
function buildTrayMenuTemplate(
  deps: TrayDeps,
  recentChats: RecentChat[]
): MenuItemConstructorOptions[] {
  const template: MenuItemConstructorOptions[] = deps.meeting?.trayItems() ?? []
  if (template.length > 0) template.push({ type: 'separator' })
  if (recentChats.length > 0) {
    template.push({ label: 'Recent Chats', enabled: false })
    for (const chat of recentChats.slice(0, RECENT_CHATS_INLINE)) {
      template.push(chatMenuItem(chat, deps))
    }
    const overflow = recentChats.slice(RECENT_CHATS_INLINE)
    if (overflow.length > 0) {
      template.push({
        label: 'More',
        submenu: overflow.map((chat) => chatMenuItem(chat, deps)),
      })
    }
    template.push({ type: 'separator' })
  }
  template.push(
    { label: 'New Chat', click: () => deps.openMainWindow(newChatRoute(deps.lastRoute())) },
    { label: 'Quick Chat', click: deps.openQuickChat },
    { label: 'Open Sim', click: () => deps.openMainWindow() },
    { type: 'separator' },
    // Plain item, not role:'quit' — macOS Tahoe auto-decorates standard roles
    // with SF Symbol icons and the ⌘Q badge, which this menu doesn't want.
    { label: 'Quit Sim', click: () => app.quit() }
  )
  return template
}

export interface TrayHandle {
  /**
   * Drops the cached chat titles and stops the refresh until a sign-in resumes
   * it. Called from the sign-out teardown: the titles are the previous user's
   * data and must not outlive their session.
   */
  clearRecentChats(): void
  /**
   * Reads the recent chats now and restarts the periodic refresh, which stops
   * at sign-out or once Sim answers that no one is signed in. Called on a
   * sign-in or a session rotation.
   */
  resumeRecentChats(): void
  /** Redraws what the menu and icon say about a meeting. */
  refreshMeeting(): void
  destroy(): void
}

/** Monochrome template glyph that macOS tints for the menu bar, with the environment subscript. */
function macTrayIcon(channel: DesktopChannel): NativeImage | null {
  const iconPath = join(app.getAppPath(), 'static', 'tray', 'simTemplate.png')
  const sourceIcon = nativeImage.createFromPath(iconPath)
  if (sourceIcon.isEmpty()) {
    logger.error('Tray icon missing; skipping tray install', { iconPath })
    return null
  }
  const marker = trayEnvironmentMarker(channel)
  const icon = marker ? addTrayEnvironmentSubscript(sourceIcon, marker) : sourceIcon
  icon.setTemplateImage(true)
  return icon
}

/**
 * The part of the 512px dock icon the tray shows: its squircle fills 412px inside a 50px
 * transparent margin, so this keeps the squircle plus the 4% padding the `.ico` frames from
 * `scripts/generate-windows-icons.ts` give it, and the tray matches the taskbar icon.
 */
const WINDOWS_TRAY_ICON_CROP = { x: 32, y: 32, width: 448, height: 448 }

/**
 * Full-colour app icon for the Windows notification area, which never tints
 * template images (a black glyph vanishes on a dark taskbar). The per-channel
 * app icon already marks its environment, so no subscript is drawn. Each
 * scale gets its own downsample so the icon stays crisp at 125-200% DPI.
 */
function windowsTrayIcon(channel: DesktopChannel): NativeImage | null {
  const iconPath = join(app.getAppPath(), 'static', CHANNEL_IDENTITIES[channel].dockIcon)
  const source = nativeImage.createFromPath(iconPath)
  if (source.isEmpty()) {
    logger.error('Tray icon missing; skipping tray install', { iconPath })
    return null
  }
  const sized = (scale: number) => {
    const edge = Math.round(WINDOWS_TRAY_ICON_SIZE * scale)
    return source
      .crop(WINDOWS_TRAY_ICON_CROP)
      .resize({ width: edge, height: edge, quality: 'best' })
  }
  const icon = sized(1)
  for (const scaleFactor of WINDOWS_TRAY_SCALE_FACTORS) {
    icon.addRepresentation({ scaleFactor, buffer: sized(scaleFactor).toPNG() })
  }
  return icon
}

/**
 * The macOS status item owns an attached native menu, so macOS handles its
 * selected/open state and a second icon click closes it normally. Recent chats
 * refresh independently; each result swaps the attached menu for the next
 * open without putting network or menu construction on the click path.
 */
export function installTray(deps: TrayDeps): TrayHandle | null {
  const channel = channelForOrigin(deps.appOrigin())
  const isWindows = (deps.platform ?? process.platform) === 'win32'
  const icon = isWindows ? windowsTrayIcon(channel) : macTrayIcon(channel)
  if (!icon) return null

  const tray = new Tray(icon)
  tray.setIgnoreDoubleClickEvents(true)
  tray.setToolTip(CHANNEL_IDENTITIES[channel].name)
  // Windows opens the context menu only on right-click; a left-click is "show me Sim".
  if (isWindows) tray.on('click', () => deps.openMainWindow())

  let refreshPromise: Promise<boolean> | null = null
  /**
   * Bumped on every sign-out, sign-in and destroy. A response read under an
   * earlier session neither fills the menu nor stops the refresh, and work
   * queued under one (a launch retry, a resume's re-read) never runs.
   */
  let sessionGeneration = 0
  let cachedChats: RecentChat[] = []
  let refreshTimer: ReturnType<typeof setInterval> | null = null

  /** Null when Sim says no one is signed in (401). */
  const fetchRecentChats = async (): Promise<RecentChat[] | null> => {
    const ses = session.fromPartition(deps.partition())
    const response = await ses.fetch(
      // Only workspace chats link anywhere, so Sim drops the rest before the limit.
      `${deps.appOrigin()}${CHATS_API_PATH}?limit=${RECENT_CHATS_TOTAL}&workspaceOnly=true`,
      {
        credentials: 'include',
        signal: AbortSignal.timeout(CHATS_FETCH_TIMEOUT_MS),
      }
    )
    // Signed out is an ANSWER, not a failure: the correct list for no user is
    // empty. Throwing here would fall into the catch below and leave the
    // previous user's chat titles in the menu until someone signed back in.
    if (response.status === 401) {
      return null
    }
    // Refused, possibly by a proxy rather than Sim: show nothing, keep asking.
    if (response.status === 403) {
      return []
    }
    if (!response.ok) {
      throw new Error(`chats fetch failed: ${response.status}`)
    }
    return parseRecentChats(await response.json())
  }

  const redraw = () => {
    if (tray.isDestroyed()) return
    tray.setContextMenu(Menu.buildFromTemplate(buildTrayMenuTemplate(deps, cachedChats)))
    if (deps.meeting) tray.setTitle(deps.meeting.trayTitle())
  }
  redraw()
  // The unread dot follows the system theme.
  nativeTheme.on('updated', redraw)

  const replaceCachedChats = (chats: RecentChat[]) => {
    cachedChats = chats
    redraw()
  }

  /** Update the cached menu for the next open while sharing one in-flight request. */
  const refreshChats = (): Promise<boolean> => {
    if (refreshPromise) return refreshPromise
    const generation = sessionGeneration
    refreshPromise = (async () => {
      try {
        const chats = await fetchRecentChats()
        // A sign-out or sign-in while this was in flight invalidates the
        // result — it was read with the previous session's cookie.
        if (generation === sessionGeneration) {
          replaceCachedChats(chats ?? [])
          // Signed out stays signed out until a sign-in resumes the refresh.
          if (!chats) stopRefreshing()
        }
        return true
      } catch (error) {
        // Offline or an older server: keep the last good list rather than
        // blanking a menu that is still correct.
        logger.info('Recent chats unavailable for tray menu', { error })
        return false
      } finally {
        refreshPromise = null
      }
    })()
    return refreshPromise
  }

  // Keep the cache (and the status dots) current even when the tray hasn't
  // been clicked in a while.
  let warmUpRetry: ReturnType<typeof setTimeout> | null = null
  const startRefreshing = () => {
    if (refreshTimer) return
    refreshTimer = setInterval(() => void refreshChats(), CHATS_REFRESH_INTERVAL_MS)
    refreshTimer.unref?.()
  }
  const stopRefreshing = () => {
    if (refreshTimer) clearInterval(refreshTimer)
    refreshTimer = null
    if (warmUpRetry) clearTimeout(warmUpRetry)
    warmUpRetry = null
  }
  startRefreshing()

  // Warm the cache with retries: at launch the first fetch races the server
  // (dev recompiles, app cold start), and a single failed warm-up would leave
  // recents stale until the periodic refresh. The retries belong to the launch
  // session: a sign-out, sign-in or destroy ends them.
  const WARM_UP_BACKOFF_MS = [2_000, 5_000, 10_000, 20_000]
  const launchGeneration = sessionGeneration
  const warmUp = async (attempt = 0) => {
    if (tray.isDestroyed()) return
    const refreshed = await refreshChats()
    if (
      !refreshed &&
      attempt < WARM_UP_BACKOFF_MS.length &&
      launchGeneration === sessionGeneration
    ) {
      warmUpRetry = setTimeout(() => {
        warmUpRetry = null
        void warmUp(attempt + 1)
      }, WARM_UP_BACKOFF_MS[attempt])
      warmUpRetry.unref?.()
    }
  }
  void warmUp()

  return {
    clearRecentChats() {
      sessionGeneration += 1
      stopRefreshing()
      replaceCachedChats([])
    },
    resumeRecentChats() {
      sessionGeneration += 1
      const generation = sessionGeneration
      startRefreshing()
      // A read still in flight answers for the previous session; read again once
      // it settles, unless this session has ended by then.
      void (refreshPromise ?? Promise.resolve()).then(() => {
        if (generation === sessionGeneration) void refreshChats()
      })
    },
    refreshMeeting: redraw,
    destroy() {
      // Nothing read from here on is wanted.
      sessionGeneration += 1
      stopRefreshing()
      nativeTheme.off('updated', redraw)
      if (!tray.isDestroyed()) {
        tray.destroy()
      }
    },
  }
}
