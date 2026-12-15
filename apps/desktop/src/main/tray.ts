import { join } from 'node:path'
import { createLogger } from '@sim/logger'
import { isRecordLike } from '@sim/utils/object'
import { truncate } from '@sim/utils/string'
import type { MenuItemConstructorOptions, NativeImage } from 'electron'
import { app, Menu, nativeImage, session, Tray } from 'electron'
import { newChatRoute, organizationIdFromRoute } from '@/main/app-routes'
import { channelForOrigin } from '@/main/config'
import { CHANNEL_IDENTITIES, type DesktopChannel } from '@/shared/channel-identity'

const logger = createLogger('DesktopTray')

/** Chat status dot colors, mirroring the sidebar's ConversationListItem. */
const ACTIVE_DOT_COLOR = { r: 0xea, g: 0xb3, b: 0x08 } // yellow: stream in progress
const UNREAD_DOT_COLOR = { r: 0x33, g: 0xc4, b: 0x82 } // green: finished, not yet seen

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
/**
 * The viewer's organization surface: the organization the last route names, as New Chat opens, or
 * with none named, the one they land in.
 */
const SURFACE_API_PATH = '/api/organizations/surface'
/** The organization's chats, most recent first, as the web app's sidebar lists them. */
const CHATS_API_PATH = '/api/mothership/chats'

/**
 * Chat status for the menu dot, mirroring the sidebar's semantics:
 * `active` (yellow) = a stream is running; `unread` (green) = finished after
 * the user last saw the chat.
 */
type RecentChatStatus = 'active' | 'unread' | 'none'

export interface RecentChat {
  id: string
  title: string
  /** The chat's page in the web app. */
  route: string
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

/** The organization id of a `GET /api/organizations/surface` response, or null for any other shape. */
function parseOrganizationId(payload: unknown): string | null {
  if (!isRecordLike(payload) || !isRecordLike(payload.organization)) return null
  const { id } = payload.organization
  return typeof id === 'string' && id ? id : null
}

/**
 * Extracts tray-usable chats from the organization's chat list
 * (`GET /api/mothership/chats?organizationId=`), already sorted by recency server-side. Each opens
 * at its chat page in the organization.
 */
export function parseRecentChats(
  payload: unknown,
  organizationId: string,
  limit: number = RECENT_CHATS_TOTAL
): RecentChat[] {
  if (typeof payload !== 'object' || payload === null) {
    return []
  }
  const chats = (payload as { data?: unknown }).data
  if (!Array.isArray(chats)) {
    return []
  }
  const organization = `/o/${encodeURIComponent(organizationId)}`
  const result: RecentChat[] = []
  for (const chat of chats) {
    if (result.length >= limit) {
      break
    }
    if (typeof chat !== 'object' || chat === null) {
      continue
    }
    const { id, title } = chat as { id?: unknown; title?: unknown }
    if (typeof id !== 'string' || !id) {
      continue
    }
    result.push({
      id,
      title: typeof title === 'string' && title.trim() ? title.trim() : 'Untitled chat',
      route: `${organization}/chat/${encodeURIComponent(id)}`,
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

let dotImages: { active: NativeImage; unread: NativeImage } | null = null

function statusDotImage(status: RecentChatStatus): NativeImage | undefined {
  if (status === 'none') {
    return undefined
  }
  if (!dotImages) {
    dotImages = {
      active: createDotImage(ACTIVE_DOT_COLOR),
      unread: createDotImage(UNREAD_DOT_COLOR),
    }
  }
  return status === 'active' ? dotImages.active : dotImages.unread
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
    click: () => deps.openMainWindow(chat.route),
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
   * Drops the cached chat titles. Called from the sign-out teardown: the titles
   * are the previous user's data and must not outlive their session.
   */
  clearRecentChats(): void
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
  let cacheGeneration = 0
  let cachedChats: RecentChat[] = []

  const fetchRecentChats = async (): Promise<RecentChat[]> => {
    const ses = session.fromPartition(deps.partition())
    const read = (path: string) =>
      ses.fetch(`${deps.appOrigin()}${path}`, {
        credentials: 'include',
        signal: AbortSignal.timeout(CHATS_FETCH_TIMEOUT_MS),
      })
    // Signed out is an ANSWER, not a failure: the correct list for no user is
    // empty. Throwing here would fall into the catch below and leave the
    // previous user's chat titles in the menu until someone signed back in.
    const signedOut = (response: { status: number }) =>
      response.status === 401 || response.status === 403
    const lastOrganizationId = organizationIdFromRoute(deps.lastRoute())
    const scoped = lastOrganizationId
      ? await read(
          `${SURFACE_API_PATH}?${new URLSearchParams({ organizationId: lastOrganizationId })}`
        )
      : null
    // The last route's organization refusing the viewer (they left it, or it was retired) is not a
    // sign-out: list the organization they land in instead.
    const surface =
      scoped && scoped.status !== 403 && scoped.status !== 404
        ? scoped
        : await read(SURFACE_API_PATH)
    if (signedOut(surface)) {
      return []
    }
    if (!surface.ok) {
      throw new Error(`organization fetch failed: ${surface.status}`)
    }
    const organizationId = parseOrganizationId(await surface.json())
    if (!organizationId) {
      throw new Error('organization fetch returned no organization')
    }
    const response = await read(
      `${CHATS_API_PATH}?${new URLSearchParams({ organizationId, scope: 'active' })}`
    )
    if (signedOut(response)) {
      return []
    }
    if (!response.ok) {
      throw new Error(`chats fetch failed: ${response.status}`)
    }
    return parseRecentChats(await response.json(), organizationId)
  }

  const redraw = () => {
    if (tray.isDestroyed()) return
    tray.setContextMenu(Menu.buildFromTemplate(buildTrayMenuTemplate(deps, cachedChats)))
    if (deps.meeting) tray.setTitle(deps.meeting.trayTitle())
  }
  redraw()

  const replaceCachedChats = (chats: RecentChat[]) => {
    cachedChats = chats
    redraw()
  }

  /** Update the cached menu for the next open while sharing one in-flight request. */
  const refreshChats = (): Promise<boolean> => {
    if (refreshPromise) return refreshPromise
    const generation = cacheGeneration
    refreshPromise = (async () => {
      try {
        const chats = await fetchRecentChats()
        // A sign-out while this was in flight invalidates the result — it was
        // read with the previous user's cookie.
        if (generation === cacheGeneration) {
          replaceCachedChats(chats)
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

  // Warm the cache with retries: at launch the first fetch races the server
  // (dev recompiles, app cold start), and a single failed warm-up would leave
  // recents stale until the periodic refresh.
  const WARM_UP_BACKOFF_MS = [2_000, 5_000, 10_000, 20_000]
  const warmUp = async (attempt = 0) => {
    if (tray.isDestroyed()) return
    const refreshed = await refreshChats()
    if (!refreshed && attempt < WARM_UP_BACKOFF_MS.length && !tray.isDestroyed()) {
      setTimeout(() => void warmUp(attempt + 1), WARM_UP_BACKOFF_MS[attempt]).unref?.()
    }
  }
  void warmUp()

  // Keep the cache (and the status dots) current even when the tray hasn't
  // been clicked in a while.
  const refreshTimer = setInterval(() => void refreshChats(), CHATS_REFRESH_INTERVAL_MS)
  refreshTimer.unref?.()

  return {
    clearRecentChats() {
      cacheGeneration += 1
      replaceCachedChats([])
    },
    refreshMeeting: redraw,
    destroy() {
      clearInterval(refreshTimer)
      if (!tray.isDestroyed()) {
        tray.destroy()
      }
    },
  }
}
