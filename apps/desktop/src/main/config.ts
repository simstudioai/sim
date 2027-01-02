import { copyFileSync, readFileSync } from 'node:fs'
import type { MeetingShortcut, QuickChatShortcut } from '@sim/desktop-bridge'
import { createLogger } from '@sim/logger'
import { isLoopbackHostname } from '@sim/security/ssrf'
import { writeJsonFileAtomicallySync } from '@/main/atomic-json-file'
import type { DesktopChannel } from '@/shared/channel-identity'
import type { Microphone } from '@/shared/meeting-capture'

/** settings.json is meant to be readable when a user opens it. */
const SETTINGS_INDENT = 2

const logger = createLogger('DesktopConfig')

/**
 * The server origin fresh installs point at. `scripts/build.ts` can bake an
 * override in via SIM_DESKTOP_DEFAULT_ORIGIN (per-environment builds: dev,
 * staging, localhost); official builds default to production. The esbuild
 * define replaces the env read at bundle time, so a packaged app never
 * consults the runtime environment for this. http is accepted only for
 * loopback origins (the localhost dev-server channel).
 *
 * This must be the origin the server actually *serves*, not a hostname that
 * redirects to it. Every environment canonicalizes the apex to `www` (the load
 * balancer 301s `sim.ai` → `www.sim.ai`), and the navigation guards compare
 * origins for exact equality — so an apex origin here silently leaves every
 * page off-origin, which reclassifies social login as an integration connect
 * and strands the sign-in in the browser with no way back.
 *
 * Changing this does NOT reach installs that already persisted the old value —
 * see {@link canonicalOrigin}.
 */
function isValidBakedOrigin(origin: string | undefined): origin is string {
  if (!origin) return false
  try {
    const url = new URL(origin)
    if (url.protocol === 'https:') return true
    return url.protocol === 'http:' && isLoopbackHostname(url.hostname)
  } catch {
    return false
  }
}

export const DEFAULT_ORIGIN = isValidBakedOrigin(process.env.SIM_DESKTOP_DEFAULT_ORIGIN)
  ? process.env.SIM_DESKTOP_DEFAULT_ORIGIN
  : 'https://www.sim.ai'

/** The channel a build baked to `origin` belongs to; unrecognized hosts are production. */
export function channelForOrigin(origin: string): DesktopChannel {
  try {
    const host = new URL(origin).hostname.toLowerCase()
    if (isLoopbackHostname(host)) return 'local'
    if (host === 'dev.sim.ai' || host.endsWith('.dev.sim.ai')) return 'dev'
    if (host === 'staging.sim.ai' || host.endsWith('.staging.sim.ai')) return 'staging'
    return 'prod'
  } catch {
    return 'prod'
  }
}

export interface WindowBounds {
  x?: number
  y?: number
  width: number
  height: number
}

export interface BrowserKnownSiteSetting {
  hostname: string
  lastVisitedAt: string
  signInCompletedAt?: string
  /** The last visit was over plain HTTP, so Home reopens the site on `http:`. */
  insecure?: true
  /** The last visit's port, when it wasn't the scheme's default. */
  port?: number
}

export interface DesktopSettings {
  origin: string
  windowBounds?: WindowBounds
  zoomLevel?: number
  lastRoute?: string
  /** Routes of the other app windows open when an update relaunch was committed. */
  updateRelaunchRoutes?: string[]
  themeBackground?: 'dark' | 'light'
  blockThirdPartyAnalytics?: boolean
  trayEnabled?: boolean
  notificationsEnabled?: boolean
  notificationSounds?: boolean
  notificationsOnlyWhenUnfocused?: boolean
  launchAtLogin?: boolean
  autoDownloadUpdates?: boolean
  /** Set once the offer to move Sim into Applications (for automatic updates) was shown. */
  moveToApplicationsOffered?: boolean
  browserEnabled?: boolean
  /** Whether omnibox typing may request live Google search completions. */
  browserSearchSuggestionsEnabled?: boolean
  terminalEnabled?: boolean
  fullFileAccess?: boolean
  /** Keep the machine awake while a chat is running desktop work in the background. */
  preventSleepWhileRunning?: boolean
  /** Global shortcut for the quick chat window; null is off, absent is the platform default. */
  quickChatShortcut?: QuickChatShortcut | null
  /** Global shortcuts for meetings; null or absent is off. */
  meetingRecordShortcut?: MeetingShortcut | null
  meetingHideShortcut?: MeetingShortcut | null
  /** Where the recording pill was left, and whether the meeting window fills the screen's edge. */
  meetingPillPosition?: { x: number; y: number }
  meetingWindowDocked?: boolean
  /** The microphone meetings hear the person through; absent is this Mac's default. */
  meetingMicrophone?: Microphone
  /**
   * Whether a call in another app, or a meeting on the person's calendar as it begins, brings the
   * offer to record it; absent is on.
   */
  meetingCallPrompt?: boolean
  /** The apps, by name, whose calls never bring that offer. */
  meetingCallPromptMuted?: string[]
  /**
   * Whether meeting voices are named after who Zoom, Meet or Teams shows speaking; absent until
   * the person is asked, at their first recording of a call.
   */
  meetingSpeakerNames?: boolean
  /** Native app access is opt-in and cleared when the signed-in account changes. */
  computerUseEnabled?: boolean
  /** Ask before operating an app for the first time; by default every unprotected app is allowed. */
  computerUseAskForApps?: boolean
  computerUseAllowedApps?: Array<{ bundleId: string; displayName: string }>
  /** Folder where the built-in browser saves downloaded files. */
  browserDownloadDirectory?: string
  /**
   * Top-level sites visited in the dedicated agent-browser profile. This is
   * local inference metadata only; no cookies, credentials, or account data
   * are persisted here.
   */
  browserKnownSites?: BrowserKnownSiteSetting[]
  /** The user the built-in browser's profile belongs to; see `browser-profile-owner.ts`. */
  browserProfileOwner?: string | null
  /** The profile was kept when its owner's session ended, and waits for the next sign-in. */
  browserProfileAwaitsOwner?: boolean
  /** A check of who signed in with a new session was under way; the next launch finishes it. */
  browserProfileCheckPending?: boolean
}

export type OriginValidation = { ok: true; origin: string } | { ok: false; error: string }

/**
 * Validates a user-supplied server origin. HTTPS is required except for
 * localhost, which may use HTTP for local development and self-host testing.
 * Returns the normalized origin (scheme + host + port, no path).
 */
export function validateOriginInput(raw: string): OriginValidation {
  const trimmed = raw.trim()
  if (!trimmed) {
    return { ok: false, error: 'Server URL is required' }
  }
  let url: URL
  try {
    url = new URL(trimmed)
  } catch {
    return { ok: false, error: 'Enter a full URL, like https://sim.example.com' }
  }
  if (url.username || url.password) {
    return { ok: false, error: 'Server URL must not contain credentials' }
  }
  if (url.protocol === 'https:') {
    return { ok: true, origin: url.origin }
  }
  if (url.protocol === 'http:' && isLoopbackHostname(url.hostname)) {
    return { ok: true, origin: url.origin }
  }
  return { ok: false, error: 'Server URL must use HTTPS (HTTP is allowed for localhost only)' }
}

/**
 * Stored origins that must be rewritten on load, because the app can no
 * longer work correctly while pointed at them.
 *
 * Every install that shipped before DEFAULT_ORIGIN moved to www persisted the
 * apex on first launch, and a build-time change alone never reaches them —
 * the stored value wins over the default. Two things break if they keep it:
 * social login is misclassified as an integration connect (see DEFAULT_ORIGIN),
 * and, because the apex no longer equals DEFAULT_ORIGIN, partitionForOrigin
 * would move them off `persist:sim` onto a fresh, empty jar — signing out
 * every existing user on update. Rewriting to the canonical origin fixes the
 * first and avoids the second: www.sim.ai IS the new DEFAULT_ORIGIN, so the
 * partition stays `persist:sim` and the session survives.
 *
 * Keyed on the exact stored string, not a host pattern: this rewrites what a
 * previous BUILD wrote, never a deliberate operator choice like a self-hosted
 * origin that happens to redirect.
 */
const ORIGIN_REWRITES: Readonly<Record<string, string>> = {
  'https://sim.ai': 'https://www.sim.ai',
}

/** Applies ORIGIN_REWRITES to a validated origin. */
export function canonicalOrigin(origin: string): string {
  return ORIGIN_REWRITES[origin] ?? origin
}

/**
 * Whether an origin is one of Sim's own deployments rather than a self-hosted
 * one. Sim-operated resources — the public status page above all — describe
 * only these, so a shell pointed elsewhere must not be offered them: telling a
 * self-hoster whose server is down to consult a page that is always green
 * sends the person who most needs an answer to the one place that has none.
 */
export function isSimCloudOrigin(origin: string): boolean {
  try {
    const host = new URL(origin).hostname.toLowerCase()
    return host === 'sim.ai' || host.endsWith('.sim.ai')
  } catch {
    return false
  }
}

/**
 * Maps a server origin to its cookie/storage partition. Each origin gets an
 * isolated persistent partition so sessions never leak across instances.
 */
export function partitionForOrigin(origin: string): string {
  if (origin === DEFAULT_ORIGIN) {
    return 'persist:sim'
  }
  return `persist:sim-${encodeURIComponent(origin)}`
}

/**
 * Validates that a value is a same-origin absolute path suitable for reload
 * targets and returnTo handoffs (single leading slash, no scheme or host).
 */
export function isSafeInternalPath(path: unknown): path is string {
  if (typeof path !== 'string' || path.length === 0 || path.length > 2048) {
    return false
  }
  if (!path.startsWith('/') || path.startsWith('//') || path.includes('\\')) {
    return false
  }
  try {
    const url = new URL(path, 'https://internal.invalid')
    return url.origin === 'https://internal.invalid'
  } catch {
    return false
  }
}

const DEFAULT_SETTINGS: DesktopSettings = {
  origin: DEFAULT_ORIGIN,
  blockThirdPartyAnalytics: true,
  notificationsEnabled: true,
  notificationSounds: true,
  notificationsOnlyWhenUnfocused: true,
  launchAtLogin: false,
  autoDownloadUpdates: true,
  browserEnabled: true,
  browserSearchSuggestionsEnabled: true,
  terminalEnabled: true,
  fullFileAccess: false,
  preventSleepWhileRunning: true,
}

/**
 * Keys an earlier release stored for the removed Browser and Terminal theme and zoom
 * pickers. Dropped on load so the next write leaves them off disk.
 */
const RETIRED_SETTINGS_KEYS = [
  'browserTheme',
  'browserDefaultZoom',
  'terminalTheme',
  'terminalDefaultZoom',
] as const

export type RetiredSettingsKey = (typeof RETIRED_SETTINGS_KEYS)[number]

/**
 * Why the settings file on disk was not used.
 *
 * - `read-error`: the file exists but could not be read (permissions, a busy
 *   volume). It may be perfectly good, so it is never replaced.
 * - `unparseable`: it was read but is not a settings object (a hand-edit's
 *   trailing comma, a truncated write).
 * - `invalid-origin`: a well-formed file whose server URL the app cannot use.
 */
export interface SettingsLoadProblem {
  kind: 'read-error' | 'unparseable' | 'invalid-origin'
}

export interface ConfigStore {
  readonly filePath: string
  isPersistenceAvailable(): boolean
  /**
   * Set when the file on disk was rejected at load; the store then runs on
   * defaults without writing. `setOrigin` repairs an unparseable or invalid
   * file, first copying it to `settings.json.bak-<timestamp>`; a file that
   * could not be read is left alone until a later launch reads it.
   */
  getLoadProblem(): SettingsLoadProblem | null
  getOrigin(): string
  setOrigin(origin: string): OriginValidation
  get<K extends keyof DesktopSettings>(key: K): DesktopSettings[K]
  set<K extends keyof DesktopSettings>(key: K, value: DesktopSettings[K]): void
  /** Writes any debounced change immediately and reports whether persistence is healthy. */
  flush(): boolean
}

/**
 * How long settings changes coalesce before hitting disk. Long enough to
 * absorb a burst (a resize drag, a run of navigations), short enough that a
 * crash loses nothing a user would notice.
 */
const SAVE_DEBOUNCE_MS = 400

/**
 * Whether a settings write is a no-op. Identity first, then structurally,
 * because the array- and object-valued settings are rebuilt
 * on every write and would never be reference-equal.
 */
function isSameSetting(current: unknown, next: unknown): boolean {
  if (current === next) return true
  return JSON.stringify(current) === JSON.stringify(next)
}

/**
 * Creates the desktop settings store backed by a single JSON file. Writes are
 * atomic (temp file + rename) so a crash mid-write never corrupts settings.
 * The SIM_DESKTOP_ORIGIN environment variable overrides the stored origin,
 * which the e2e harness uses to point the app at a fixture server.
 */
export function createConfigStore(
  filePath: string,
  env: NodeJS.ProcessEnv = process.env
): ConfigStore {
  let settings: DesktopSettings = { ...DEFAULT_SETTINGS }
  let rewroteOrigin = false
  let persistenceBlocked = false
  let loadProblem: SettingsLoadProblem | null = null
  let raw: string | null = null
  try {
    raw = readFileSync(filePath, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      loadProblem = { kind: 'read-error' }
    }
  }
  if (raw !== null) {
    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch {
      parsed = null
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      loadProblem = { kind: 'unparseable' }
    } else {
      const stored: Record<string, unknown> = { ...parsed }
      for (const key of RETIRED_SETTINGS_KEYS) delete stored[key]
      const loadedSettings = { ...DEFAULT_SETTINGS, ...(stored as Partial<DesktopSettings>) }
      const validated =
        typeof loadedSettings.origin === 'string'
          ? validateOriginInput(loadedSettings.origin)
          : null
      if (!validated?.ok) {
        loadProblem = {
          kind: typeof loadedSettings.origin === 'string' ? 'invalid-origin' : 'unparseable',
        }
      } else {
        const loaded = validated.origin
        settings = loadedSettings
        settings.origin = canonicalOrigin(loaded)
        rewroteOrigin = settings.origin !== loaded
        if (rewroteOrigin) {
          logger.info('Rewrote stored server origin to its canonical form', {
            from: loaded,
            to: settings.origin,
          })
        }
      }
    }
  }
  if (loadProblem) {
    persistenceBlocked = true
    settings = { ...DEFAULT_SETTINGS }
    rewroteOrigin = false
    logger.warn(
      'Desktop settings persistence is unavailable because the existing file is invalid',
      {
        problem: loadProblem.kind,
      }
    )
  }

  const envOverride = env.SIM_DESKTOP_ORIGIN ? validateOriginInput(env.SIM_DESKTOP_ORIGIN) : null
  if (env.SIM_DESKTOP_ORIGIN && !envOverride?.ok) {
    logger.warn('Ignoring invalid SIM_DESKTOP_ORIGIN override', { value: env.SIM_DESKTOP_ORIGIN })
  }

  let saveTimer: ReturnType<typeof setTimeout> | null = null
  /** Changes a failed write left only in memory; every later write retries them. */
  let unsavedChanges = false
  /**
   * Set by a failed write and cleared only when `setOrigin` writes: account-bearing stores were
   * gated on persistence when they opened, so an ordinary write that recovers does not re-admit
   * them mid-run.
   */
  let writeFailedThisSession = false

  /** Writes the whole file now and cancels any pending debounced write. */
  const writeNow = (): boolean => {
    if (saveTimer) clearTimeout(saveTimer)
    saveTimer = null
    if (persistenceBlocked) return false
    try {
      writeJsonFileAtomicallySync(filePath, settings, SETTINGS_INDENT)
      unsavedChanges = false
      return true
    } catch (error) {
      unsavedChanges = true
      writeFailedThisSession = true
      logger.error('Failed to persist desktop settings', { error })
      return false
    }
  }

  /**
   * Coalesces writes. `save` is a synchronous mkdir + write + rename of the
   * whole settings file on the main thread, and the callers are not rare: the
   * known-sites list is rewritten on browser navigation and sign-in, pinned
   * tabs on every pin change, window bounds on every resize step. Debouncing
   * here rather than per-caller is what makes that safe by default — two
   * callers had already hand-rolled their own timers, and the ones that had
   * not were paying a full fsync per event.
   */
  const save = () => {
    if (persistenceBlocked || saveTimer) return
    saveTimer = setTimeout(writeNow, SAVE_DEBOUNCE_MS)
    saveTimer.unref?.()
  }

  // Persist a rewrite immediately rather than waiting for the next debounced
  // write: the partition and every navigation check already use the canonical
  // value from here on, so a crash before the next save must not leave the
  // file claiming an origin the running app is no longer using.
  if (rewroteOrigin) {
    writeNow()
  }

  return {
    filePath,
    isPersistenceAvailable() {
      return !persistenceBlocked && !writeFailedThisSession
    },
    getLoadProblem() {
      return loadProblem
    },
    getOrigin() {
      if (envOverride?.ok) {
        return envOverride.origin
      }
      return settings.origin
    },
    setOrigin(raw: string) {
      const validated = validateOriginInput(raw)
      if (!validated.ok) {
        return validated
      }
      // Same canonicalization the load path applies (ORIGIN_REWRITES).
      // Without it, entering the apex origin mid-session persists it and
      // immediately drives the wrong cookie partition and social-login
      // classification for the rest of the session — the load-time rewrite
      // only repairs it on the next launch. The canonical origin is also
      // returned so the caller sees what was actually stored.
      const origin = canonicalOrigin(validated.origin)
      if (persistenceBlocked) {
        if (loadProblem?.kind === 'read-error') {
          return {
            ok: false,
            error:
              "Sim couldn't read its settings file and won't replace it. Restart Sim to try again",
          }
        }
        const previousOrigin = settings.origin
        try {
          // The repair replaces the file, so the user's hand edits are kept aside first.
          if (loadProblem) {
            copyFileSync(
              filePath,
              `${filePath}.bak-${new Date().toISOString().replace(/[:.]/g, '-')}`
            )
          }
          settings.origin = origin
          writeJsonFileAtomicallySync(filePath, settings, SETTINGS_INDENT)
          persistenceBlocked = false
          loadProblem = null
          logger.warn('Recovered desktop settings persistence')
          return { ok: true, origin }
        } catch (error) {
          settings.origin = previousOrigin
          logger.error('Could not recover invalid desktop settings', { error })
          return { ok: false, error: "Couldn't repair the desktop settings file" }
        }
      }
      // Re-confirming the origin already stored is the common case in the
      // server picker, and setOrigin's write is a synchronous mkdir + whole-file
      // write + rename on the main thread, so it writes only what is pending —
      // which includes the cleared permissions a server-change teardown left
      // for this write to persist.
      if (origin === settings.origin) {
        if (!saveTimer && !unsavedChanges) return { ok: true, origin }
        if (!writeNow()) return { ok: false, error: "Couldn't save the desktop settings file" }
        writeFailedThisSession = false
        return { ok: true, origin }
      }
      const previousOrigin = settings.origin
      settings.origin = origin
      // Not debounced: changing the origin tears the session down and
      // reloads, so a pending write could be lost on the way out — and this
      // is the one setting whose loss strands the app on the wrong server.
      if (!writeNow()) {
        settings.origin = previousOrigin
        return { ok: false, error: "Couldn't save the desktop settings file" }
      }
      // A server change relaunches, so the stores reopen against a file that now writes.
      writeFailedThisSession = false
      return { ok: true, origin }
    },
    get(key) {
      return settings[key]
    },
    set(key, value) {
      // Structural, not `===`. Reference equality can never hold for the array
      // values this store carries (known sites, pinned tabs, window bounds are
      // all freshly built), so the guard was dead for exactly the keys written
      // most often — every one of them fell through to a write.
      if (isSameSetting(settings[key], value)) {
        return
      }
      settings[key] = value
      save()
    },
    flush() {
      return saveTimer || unsavedChanges ? writeNow() : !persistenceBlocked
    },
  }
}
