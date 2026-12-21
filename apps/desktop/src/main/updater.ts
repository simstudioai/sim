import { execFile } from 'node:child_process'
import { constants, existsSync, unlinkSync } from 'node:fs'
import { access } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import {
  DESKTOP_UPDATE_ARTIFACTS,
  type DesktopUpdateArtifacts,
  type DesktopUpdateState,
} from '@sim/desktop-bridge'
import { createLogger } from '@sim/logger'
import { toStringOrNull } from '@sim/utils/coerce'
import { getErrorMessage } from '@sim/utils/errors'
import { toRecord } from '@sim/utils/object'
import type { BrowserWindow } from 'electron'
import { app, autoUpdater as squirrelUpdater, dialog, net } from 'electron'
import { readFileWithinLimitSync, writeJsonFileAtomicallySync } from '@/main/atomic-json-file'
import { channelForOrigin, DEFAULT_ORIGIN } from '@/main/config'
import { showShellDialog } from '@/main/dialogs'
import { readManagedBoolean } from '@/main/managed-preferences'
import { isSafeExternalUrl, openExternalSafe } from '@/main/navigation'
import type { EventRecorder } from '@/main/observability'
import { showShellDialogOver } from '@/main/visible-dialog'
import { CHANNEL_IDENTITIES } from '@/shared/channel-identity'

const logger = createLogger('DesktopUpdater')

const INITIAL_CHECK_DELAY_MS = 10_000
const PRERELEASE_CHECK_INTERVAL_MS = 5 * 60 * 1000
const STABLE_CHECK_INTERVAL_MS = 30 * 60 * 1000
const UPDATE_CHECK_TIMEOUT_MS = 10_000
const INTERACTIVE_FEEDBACK_TIMEOUT_MS = 12_000
const FEED_STATUS_HEADER = 'x-sim-desktop-update-feed'
const MAX_UPDATE_MANIFEST_BYTES = 256 * 1024
/**
 * electron-updater's socket timeout never fires under Electron's net stack, so
 * a download that stops receiving bytes would otherwise stay `downloading` for
 * the life of the process, with every check and the update gate locked out.
 */
const DOWNLOAD_STALL_TIMEOUT_MS = 2 * 60 * 1000
/**
 * Background checks back off after a download or native install fails, so a
 * shell that cannot apply an update does not re-download it (and re-prompt for
 * permission) on every check. A check the user asks for always runs.
 */
const FAILURE_BACKOFF_BASE_MS = 60 * 60 * 1000
const FAILURE_BACKOFF_MAX_MS = 24 * 60 * 60 * 1000

export type UpdateChannel = 'latest' | 'staging' | 'dev'

/** Reads a small updater manifest without allowing an origin to fill main-process memory. */
export async function readUpdateManifest(response: Response): Promise<string | null> {
  if (!response.ok) return null
  const declaredLength = response.headers.get('content-length')
  if (declaredLength !== null) {
    const bytes = Number(declaredLength)
    if (!Number.isSafeInteger(bytes) || bytes < 0 || bytes > MAX_UPDATE_MANIFEST_BYTES) {
      throw new Error('Update manifest exceeded the size limit')
    }
  }

  if (!response.body) return ''
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let bytesRead = 0
  let manifest = ''
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      bytesRead += value.byteLength
      if (bytesRead > MAX_UPDATE_MANIFEST_BYTES) {
        await reader.cancel()
        throw new Error('Update manifest exceeded the size limit')
      }
      manifest += decoder.decode(value, { stream: true })
    }
    return manifest + decoder.decode()
  } finally {
    reader.releaseLock()
  }
}

/**
 * The per-environment update feed served by the Sim deployment this shell is
 * pointed at (`/api/desktop/update/latest-mac.yml` or `latest.yml`). Each environment pins
 * which shell build its clients are offered — dev serves dev builds,
 * staging serves staging builds, prod stable — so the environment, not the client, is the
 * channel. Returns null for origins that can't host a feed.
 */
export function feedUrlForOrigin(origin: string): string | null {
  try {
    const url = new URL(origin)
    if (url.protocol !== 'https:' && url.protocol !== 'http:') {
      return null
    }
    return `${url.origin}/api/desktop/update`
  } catch {
    return null
  }
}

/**
 * Where the feed rewrites every manifest entry to. Downloads are constrained to
 * the running channel's repository, the manifest version's tag, and the exact
 * artifact names produced by the release workflow.
 */
const RELEASE_ASSET_ORIGIN = 'https://github.com'
const RELEASE_REPOSITORIES: Record<UpdateChannel, string> = {
  latest: 'simstudioai/sim',
  staging: 'simstudioai/sim-desktop-releases',
  dev: 'simstudioai/sim-desktop-releases',
}

/**
 * What differs between the platforms that self-update: the manifest
 * electron-updater requests, the artifacts a release may point it at, and how a
 * downloaded update becomes installable.
 */
interface UpdatePlatform extends DesktopUpdateArtifacts {
  /**
   * macOS hands the downloaded zip to Squirrel.Mac, which stages it and only
   * then reports `update-downloaded` on Electron's native updater. NSIS has no
   * native step: electron-updater's own `update-downloaded` fires after it has
   * verified the installer's Authenticode publisher.
   */
  nativeStaging: boolean
}

const MAC_UPDATE_PLATFORM: UpdatePlatform = {
  ...DESKTOP_UPDATE_ARTIFACTS.mac,
  nativeStaging: true,
}

const WINDOWS_UPDATE_PLATFORM: UpdatePlatform = {
  ...DESKTOP_UPDATE_ARTIFACTS.windows,
  nativeStaging: false,
}

/** The update pipeline for a platform, or null where the shell does not update itself. */
function updatePlatformFor(platform: NodeJS.Platform): UpdatePlatform | null {
  if (platform === 'darwin') return MAC_UPDATE_PLATFORM
  if (platform === 'win32') return WINDOWS_UPDATE_PLATFORM
  return null
}

function isReleaseAssetUrl(
  rawUrl: string,
  version: string,
  channel: UpdateChannel,
  platform: UpdatePlatform
): boolean {
  if (!isSafeExternalUrl(rawUrl)) return false
  try {
    const url = new URL(rawUrl)
    const normalizedVersion = version.replace(/^v/, '')
    const repository = RELEASE_REPOSITORIES[channel]
    const releasePath = `/${repository}/releases/download/v${normalizedVersion}/`
    const assetName = decodeURIComponent(url.pathname.slice(releasePath.length))
    const expectedAssetNames = new Set(platform.artifactNames(normalizedVersion))
    return (
      url.origin === RELEASE_ASSET_ORIGIN &&
      url.username === '' &&
      url.password === '' &&
      url.search === '' &&
      url.hash === '' &&
      url.pathname.startsWith(releasePath) &&
      !assetName.includes('/') &&
      expectedAssetNames.has(assetName)
    )
  } catch {
    return false
  }
}

/**
 * Maps the running version to its update channel: prerelease builds follow
 * their prerelease channel, stable builds only ever see stable releases.
 * Channels are strictly isolated — dev/staging builds carry their own app
 * identity (Sim Dev / Sim Staging) and update only via their origin feed;
 * the packaged GitHub fallback feed is stable-only.
 */
export function resolveUpdateChannel(version: string): UpdateChannel {
  if (/-dev(?:\.|$)/.test(version) || /-alpha(?:\.|$)/.test(version)) {
    return 'dev'
  }
  if (/-staging(?:\.|$)/.test(version) || /-beta(?:\.|$)/.test(version)) {
    return 'staging'
  }
  return 'latest'
}

/** Dev/staging shells poll rapidly; production shells use a quieter cadence. */
function updateCheckIntervalMs(version: string): number {
  return resolveUpdateChannel(version) === 'latest'
    ? STABLE_CHECK_INTERVAL_MS
    : PRERELEASE_CHECK_INTERVAL_MS
}

interface ParsedSemver {
  major: number
  minor: number
  patch: number
  prerelease: string
}

/**
 * Minimal semver parser for the defensive downgrade check (electron-updater
 * already enforces allowDowngrade=false; this guards against a tampered or
 * misconfigured feed).
 */
function parseSemver(version: string): ParsedSemver | null {
  const match = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(version.trim())
  if (!match) {
    return null
  }
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] ?? '',
  }
}

/**
 * Compares two prerelease strings by semver precedence: a missing prerelease
 * outranks any prerelease, dotted identifiers compare left to right, numeric
 * identifiers compare numerically and rank below alphanumeric ones, and a
 * shorter identifier set ranks lower when all preceding fields are equal.
 * Returns <0 when a precedes b, 0 when equal, >0 when a follows b.
 */
function comparePrerelease(a: string, b: string): number {
  if (a === b) {
    return 0
  }
  if (a === '') {
    return 1
  }
  if (b === '') {
    return -1
  }
  const as = a.split('.')
  const bs = b.split('.')
  for (let i = 0; i < Math.max(as.length, bs.length); i++) {
    const ai = as[i]
    const bi = bs[i]
    if (ai === undefined) {
      return -1
    }
    if (bi === undefined) {
      return 1
    }
    const aNum = /^\d+$/.test(ai)
    const bNum = /^\d+$/.test(bi)
    if (aNum && bNum) {
      const diff = Number(ai) - Number(bi)
      if (diff !== 0) {
        return diff < 0 ? -1 : 1
      }
    } else if (aNum) {
      return -1
    } else if (bNum) {
      return 1
    } else if (ai !== bi) {
      return ai < bi ? -1 : 1
    }
  }
  return 0
}

/**
 * True when candidate is a lower version than current, including a lower
 * prerelease of the same core version. Unparseable versions are treated as
 * downgrades and rejected.
 */
export function isDowngrade(currentVersion: string, candidateVersion: string): boolean {
  const current = parseSemver(currentVersion)
  const candidate = parseSemver(candidateVersion)
  if (!current || !candidate) {
    return true
  }
  const currentCore = [current.major, current.minor, current.patch]
  const candidateCore = [candidate.major, candidate.minor, candidate.patch]
  for (let i = 0; i < 3; i++) {
    if (candidateCore[i] !== currentCore[i]) {
      return candidateCore[i] < currentCore[i]
    }
  }
  return comparePrerelease(candidate.prerelease, current.prerelease) < 0
}

/**
 * Whether the shell can replace itself (Squirrel.Mac, or NSIS on Windows), and
 * if not, why — the manual-update copy tells the user what would turn automatic
 * updates on.
 */
type SelfUpdateCapability = 'capable' | 'outside-applications' | 'read-only' | 'unsigned'

/** The parts of electron-updater the updater uses, loaded lazily. */
type ElectronUpdaterModule = Pick<
  typeof import('electron-updater'),
  'autoUpdater' | 'CancellationToken'
>

export interface UpdaterDeps {
  getWindow: () => BrowserWindow | null
  events: EventRecorder
  /** The Sim origin this shell is pointed at — hosts the per-env update feed. */
  appOrigin: () => string
  autoDownload?: () => boolean
  /** Pushed on every pipeline state change (renderer update UI). */
  onStateChange?: (state: DesktopUpdateState) => void
  /** Test seam: overrides the lazy electron-updater load. */
  loadElectronUpdater?: () => ElectronUpdaterModule
  /** Test seam: overrides the origin feed availability probe. */
  probeOriginFeed?: (feedUrl: string) => Promise<boolean | 'no-release'>
  /** Test seam: overrides the platform's self-update eligibility detection. */
  canSelfUpdate?: () => Promise<SelfUpdateCapability>
  /**
   * Remembers that the one-time offer to move Sim into Applications was made,
   * so a user who declines is not asked again on every launch.
   */
  moveToApplicationsOffer?: { wasMade(): boolean; record(): void }
  /** Test seam: overrides the manual-mode manifest fetch (body or null). */
  fetchManifest?: (url: string) => Promise<string | null>
  /** Test seam for the platform gate: macOS and Windows update, other platforms do not. */
  platform?: NodeJS.Platform
  /** Flushes desktop-owned state before the installer terminates the process. */
  beforeInstall?: () => Promise<void>
  /** Bypasses renderer unload guards once a relaunch is committed. */
  setRelaunchPending?: (pending: boolean) => void
  /**
   * Names the work a restart would interrupt (running commands, agent
   * actions, unsaved edits). A restart asks first only when this is non-empty.
   */
  describeInFlightWork?: () => Promise<string[]>
  /** Persists the natively staged version so the next process can verify installation. */
  installStatePath?: string
}

interface UpdateInstallOptions {
  /** The shell is below the server's minimum version, so waiting is not an option. */
  mandatory?: boolean
}

export interface UpdaterHandle {
  setAutoDownload(enabled: boolean): void
  /** Current pipeline state for the renderer update UI. */
  getState(): DesktopUpdateState
  /**
   * Renderer-initiated advance: checks for an update, downloads an available
   * self-update, or opens an available manual installer.
   */
  check(): void
  /**
   * Quit and install a downloaded update (`ready`), or open the manual
   * download for an `available` update on a shell that can't self-update.
   */
  install(options?: UpdateInstallOptions): void
  /** Main-process state subscription (menu feedback). Returns unsubscribe. */
  onState(callback: (state: DesktopUpdateState) => void): () => void
  /** Why updates are manual, once detected; null while detecting. */
  getCapability(): SelfUpdateCapability | null
}

const NOOP_UPDATER_HANDLE: UpdaterHandle = {
  setAutoDownload: () => {},
  getState: () => ({ status: 'idle' }),
  check: () => {},
  install: () => {},
  onState: () => () => {},
  getCapability: () => null,
}

/**
 * Shell state when an organization deploys and updates Sim itself: a
 * configuration profile sets `disableAutoUpdates` in the app's preference domain
 * (its bundle ID, `ai.sim.desktop` for production), the key Claude Desktop also
 * uses. Sim then never checks for, downloads, or offers an update.
 */
const POLICY_DISABLED_UPDATER_HANDLE: UpdaterHandle = {
  ...NOOP_UPDATER_HANDLE,
  getState: () => ({ status: 'idle', disabledByPolicy: true }),
}

/** Reads only the profile-installed value, so a user cannot opt out with `defaults write`. */
function updatesDisabledByPolicy(platform: NodeJS.Platform): boolean {
  if (platform !== 'darwin') return false
  const bundleId = CHANNEL_IDENTITIES[channelForOrigin(DEFAULT_ORIGIN)].appId
  return readManagedBoolean(bundleId, 'disableAutoUpdates') === true
}

/** True when candidate is strictly newer than current. */
export function isNewerVersion(candidateVersion: string, currentVersion: string): boolean {
  if (!parseSemver(candidateVersion)) {
    return false
  }
  return isDowngrade(candidateVersion, currentVersion)
}

/** Accepts only strictly newer builds from the running shell's environment stream. */
function isValidUpdateCandidate(candidateVersion: string, currentVersion: string): boolean {
  return (
    resolveUpdateChannel(candidateVersion) === resolveUpdateChannel(currentVersion) &&
    isNewerVersion(candidateVersion, currentVersion)
  )
}

async function isWritable(path: string): Promise<boolean> {
  try {
    await access(path, constants.W_OK)
    return true
  } catch {
    return false
  }
}

/**
 * Squirrel.Mac can update only an app installed under /Applications that the
 * current user may replace (an admin's install run by a standard user is not),
 * and whose running bundle carries a Developer ID TeamIdentifier. On Windows
 * the NSIS updater needs the `app-update.yml` the installer build writes into
 * resources — it carries the publisher name the downloaded installer's
 * signature is checked against. Other packaged builds use the manual-download
 * pipeline.
 */
async function detectSelfUpdateCapability(
  platform: NodeJS.Platform
): Promise<SelfUpdateCapability> {
  if (platform === 'win32') {
    return app.isPackaged && existsSync(join(process.resourcesPath, 'app-update.yml'))
      ? 'capable'
      : 'unsigned'
  }
  if (!app.isInApplicationsFolder()) {
    return 'outside-applications'
  }
  const exe = app.getPath('exe')
  const bundleEnd = exe.indexOf('.app/')
  if (bundleEnd < 0) {
    return 'unsigned'
  }
  const bundlePath = exe.slice(0, bundleEnd + 4)
  if (!(await isWritable(bundlePath)) || !(await isWritable(dirname(bundlePath)))) {
    return 'read-only'
  }
  return new Promise((resolve) => {
    execFile('codesign', ['-dv', '--verbose=2', bundlePath], (error, _stdout, stderr) => {
      if (error) {
        resolve('unsigned')
        return
      }
      const team = /^TeamIdentifier=(.+)$/m.exec(stderr ?? '')
      resolve(team !== null && team[1].trim() !== 'not set' ? 'capable' : 'unsigned')
    })
  })
}

/**
 * Offers, once, to move a shell running from a disk image or Downloads into
 * Applications, the only place it can update itself. Electron relaunches the
 * moved copy; an app of the same name already there is replaced only when the
 * user says so.
 */
async function offerMoveToApplications(
  getWindow: () => BrowserWindow | null,
  offer: NonNullable<UpdaterDeps['moveToApplicationsOffer']>
): Promise<void> {
  if (offer.wasMade()) return
  offer.record()
  const options: Electron.MessageBoxOptions = {
    type: 'question',
    message: 'Move Sim to your Applications folder?',
    detail: 'Sim can update itself only when it runs from Applications.',
    buttons: ['Move to Applications', 'Not Now'],
    defaultId: 0,
    cancelId: 1,
  }
  const { response } = await showShellDialogOver(getWindow(), options, { dismissOnQuit: true })
  if (response !== 0) return
  try {
    app.moveToApplicationsFolder({
      conflictHandler: (conflict) =>
        conflict === 'existsAndRunning' ||
        dialog.showMessageBoxSync({
          type: 'question',
          message: 'Replace the Sim in your Applications folder?',
          buttons: ['Replace', 'Cancel'],
          defaultId: 0,
          cancelId: 1,
        }) === 0,
    })
  } catch (error) {
    logger.warn('Could not move Sim to Applications', {
      message: getErrorMessage(error, 'unknown'),
    })
    void showShellDialog({
      type: 'error',
      message: 'Could not move Sim to Applications',
      detail: 'Drag Sim into your Applications folder in Finder, then open it from there.',
    })
  }
}

/**
 * One update pipeline behind the shared handle: `check` looks for an update,
 * `advance` performs the `available` action (background download vs opening
 * the download in the browser), `install` performs the `ready` action.
 */
interface UpdateEngine {
  /** `interactive` requests must always publish a terminal state for their waiting UI. */
  check(interactive?: boolean): void
  advance(): void
  install(options: { mandatory: boolean }): void
  setAutoDownload(enabled: boolean): void
}

/**
 * Keeps installed shells current against the per-environment update feed:
 * checks on launch, then every five minutes for dev/staging builds or every
 * thirty minutes for production builds, and mirrors pipeline state to the
 * renderer for the settings update UI and the minimum-shell-version gate.
 *
 * Developer-ID-signed builds installed under /Applications use electron-updater.
 * Other packaged builds still poll the same feed but surface available updates
 * as manual downloads.
 */
export function initUpdater(deps: UpdaterDeps): UpdaterHandle {
  const platformName = deps.platform ?? process.platform
  const platform = updatePlatformFor(platformName)
  if (!platform) {
    return NOOP_UPDATER_HANDLE
  }
  if (!app.isPackaged && !deps.loadElectronUpdater && !deps.canSelfUpdate) {
    return NOOP_UPDATER_HANDLE
  }

  const currentVersion = app.getVersion()
  const clearInstallState = () => {
    if (!deps.installStatePath) return
    try {
      unlinkSync(deps.installStatePath)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        logger.warn('Could not clear update installation checkpoint', { error })
      }
    }
  }
  if (deps.installStatePath) {
    try {
      const pending: unknown = JSON.parse(
        readFileWithinLimitSync(deps.installStatePath, 1024).toString('utf8')
      )
      const expected = toStringOrNull(toRecord(pending).version)
      if (expected && parseSemver(expected) && parseSemver(currentVersion)) {
        deps.events.record('update_install_result', {
          expected,
          installed: currentVersion,
          success:
            resolveUpdateChannel(expected) === resolveUpdateChannel(currentVersion) &&
            !isNewerVersion(expected, currentVersion),
        })
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        logger.warn('Could not read update installation checkpoint', { error })
      }
    }
    clearInstallState()
  }
  if (updatesDisabledByPolicy(platformName)) {
    deps.events.record('update_disabled_by_policy', {})
    return POLICY_DISABLED_UPDATER_HANDLE
  }
  let state: DesktopUpdateState = { status: 'idle' }
  const listeners = new Set<(state: DesktopUpdateState) => void>()
  const setState = (next: DesktopUpdateState) => {
    state = next
    deps.onStateChange?.(next)
    for (const listener of listeners) {
      listener(next)
    }
  }

  const buildAutoEngine = (): UpdateEngine | null => {
    let electronUpdater: ElectronUpdaterModule
    try {
      electronUpdater = deps.loadElectronUpdater
        ? deps.loadElectronUpdater()
        : (require('electron-updater') as typeof import('electron-updater'))
    } catch (error) {
      logger.error('electron-updater unavailable', { error })
      return null
    }
    const { autoUpdater, CancellationToken } = electronUpdater

    const setChannelWithoutDowngrades = (channel: UpdateChannel) => {
      autoUpdater.channel = channel
      autoUpdater.allowDowngrade = false
    }
    setChannelWithoutDowngrades(resolveUpdateChannel(currentVersion))
    let autoDownloadEnabled = deps.autoDownload?.() ?? true
    // Prevents the library from fetching a candidate before Sim validates its asset URLs.
    autoUpdater.autoDownload = false
    // Explicit Update actions must reopen Sim after the installer swaps the app.
    autoUpdater.autoRunAppAfterInstall = true
    // Releases ship a full installer; there is no web-installer package to fetch.
    if (!platform.nativeStaging) autoUpdater.disableWebInstaller = true
    // Never install without vetting the downloaded version first. Enabled per
    // download in the update-downloaded handler, but only for accepted updates
    // — so a blocked/downgrade build that was already downloaded is never
    // silently installed on quit.
    autoUpdater.autoInstallOnAppQuit = false
    autoUpdater.logger = null
    let installInFlight = false
    let installConfirmationInFlight = false
    /** The version verified by the current native updater, before its feed is replaced. */
    let stagedVersion: string | null = null
    let relaunchRequested = false

    /**
     * Squirrel installs whatever it has staged when the process exits, so a
     * newer build that replaced the staged one mid-confirmation still installs.
     */
    const quitAndInstall = () => {
      if (installInFlight) return
      installInFlight = true
      void Promise.resolve()
        .then(() => deps.beforeInstall?.())
        .then(() => {
          if (state.status !== 'ready') {
            installInFlight = false
            return
          }
          deps.setRelaunchPending?.(true)
          relaunchRequested = true
          deps.events.record('update_install', {
            from: currentVersion,
            version: state.version ?? '',
          })
          if (platform.nativeStaging) {
            autoUpdater.quitAndInstall()
          } else {
            // Silent, then relaunch: the one-click installer shows no UI to confirm.
            autoUpdater.quitAndInstall(true, true)
          }
        })
        .catch((error) => {
          deps.setRelaunchPending?.(false)
          autoUpdater.autoInstallOnAppQuit = false
          installInFlight = false
          logger.error('Pre-install teardown failed', {
            message: getErrorMessage(error, 'unknown'),
          })
          deps.events.record('update_error', { message: 'Pre-install teardown failed' })
          setState({ status: 'error', version: state.version })
        })
    }

    /** Installs at once unless the restart would interrupt nameable work; then asks once. */
    const installUnlessInterrupting = async ({ mandatory }: { mandatory: boolean }) => {
      if (installInFlight || installConfirmationInFlight || state.status !== 'ready') return
      installConfirmationInFlight = true
      try {
        let work: string[] = []
        if (!mandatory) {
          try {
            work = (await deps.describeInFlightWork?.()) ?? []
          } catch (error) {
            logger.warn('Could not check for work a restart would interrupt', {
              message: getErrorMessage(error, 'unknown'),
            })
            work = ["Sim couldn't check whether restarting would interrupt any work."]
          }
        }
        if (work.length > 0) {
          const version = state.version
          const options: Electron.MessageBoxOptions = {
            type: 'warning',
            title: version ? `Restart to install Sim ${version}?` : 'Restart to update Sim?',
            message: work.join(' '),
            detail:
              'Restarting now interrupts this work. Choose Not Now to finish first; the update also installs the next time you quit Sim.',
            buttons: ['Restart and Update', 'Not Now'],
            defaultId: 0,
            cancelId: 1,
          }
          const { response } = await showShellDialogOver(deps.getWindow(), options)
          if (response !== 0) return
        }
        if (state.status === 'ready') quitAndInstall()
      } catch (error) {
        logger.warn('Could not show the restart prompt for work in progress', {
          message: getErrorMessage(error, 'unknown'),
        })
      } finally {
        installConfirmationInFlight = false
      }
    }

    let activeProbeId: number | null = null
    let nextProbeId = 0
    let probeTimeout: ReturnType<typeof setTimeout> | null = null
    let activeUpdaterCheckId: number | null = null
    let nextUpdaterCheckId = 0
    let updaterCheckTimeout: ReturnType<typeof setTimeout> | null = null
    let updaterRequestId: number | null = null
    /** The validated version offered or currently downloading. */
    let acceptedUpdateVersion: string | null = null
    /** A downloaded archive awaiting native verification and staging. */
    let pendingStagingVersion: string | null = null

    /**
     * A staged (`ready`) or offered (`available`) update keeps being re-checked
     * in the background so a newer release replaces it. Without this, a shell
     * left running across several releases installs the stale build on
     * restart and immediately offers the next one.
     */
    const isRefreshingOffer = () => state.status === 'ready' || state.status === 'available'

    const canRefreshStagedUpdate = () =>
      stagedVersion !== null &&
      autoDownloadEnabled &&
      !installInFlight &&
      !installConfirmationInFlight &&
      acceptedUpdateVersion === null &&
      pendingStagingVersion === null

    let consecutiveFailures = 0
    let retryNotBefore = 0
    /** Pushes the next background attempt out after a failed download or native install. */
    const backOff = () => {
      consecutiveFailures += 1
      retryNotBefore =
        Date.now() +
        Math.min(FAILURE_BACKOFF_BASE_MS * 2 ** (consecutiveFailures - 1), FAILURE_BACKOFF_MAX_MS)
    }

    let downloadCancellation: InstanceType<typeof CancellationToken> | null = null
    let stallTimer: ReturnType<typeof setTimeout> | null = null
    const clearStallTimer = () => {
      if (stallTimer !== null) clearTimeout(stallTimer)
      stallTimer = null
    }
    /**
     * Re-armed by every downloading state, so it fires only after a stretch with
     * no progress. Only the archive transfer is watched: once it lands, Squirrel's
     * native preparation cannot be cancelled and reports its own outcome.
     */
    const armStallTimer = (version: string) => {
      clearStallTimer()
      stallTimer = setTimeout(() => {
        stallTimer = null
        downloadCancellation?.cancel()
        failDownload(version, new Error('Update download stalled'))
      }, DOWNLOAD_STALL_TIMEOUT_MS)
    }
    listeners.add((next) => {
      if (next.status === 'downloading' && next.version && pendingStagingVersion === null) {
        armStallTimer(next.version)
      } else {
        clearStallTimer()
      }
    })

    const failDownload = (version: string, error: unknown) => {
      if (acceptedUpdateVersion !== version && pendingStagingVersion !== version) return
      acceptedUpdateVersion = null
      pendingStagingVersion = null
      downloadCancellation = null
      const message = getErrorMessage(error, 'unknown')
      logger.warn('Update download failed', { message })
      deps.events.record('update_error', { message })
      backOff()
      if (stagedVersion !== null) {
        setState({ status: 'ready', version: stagedVersion })
      } else {
        autoUpdater.autoInstallOnAppQuit = false
        setState({ status: 'error', version })
      }
    }

    const download = (version: string) => {
      acceptedUpdateVersion = version
      const cancellation = new CancellationToken()
      downloadCancellation = cancellation
      setState({ status: 'downloading', version })
      void autoUpdater.downloadUpdate(cancellation).catch((error) => failDownload(version, error))
    }

    const finishProbe = (probeId: number) => {
      if (activeProbeId !== probeId) return
      activeProbeId = null
      if (probeTimeout !== null) {
        clearTimeout(probeTimeout)
        probeTimeout = null
      }
    }
    const finishUpdaterCheck = (checkId: number) => {
      if (activeUpdaterCheckId !== checkId) return
      activeUpdaterCheckId = null
      if (updaterCheckTimeout !== null) {
        clearTimeout(updaterCheckTimeout)
        updaterCheckTimeout = null
      }
    }

    autoUpdater.on('checking-for-update', () => {
      if (activeUpdaterCheckId === null || isRefreshingOffer()) return
      setState({ status: 'checking' })
    })

    autoUpdater.on('update-not-available', () => {
      const checkId = activeUpdaterCheckId
      if (checkId === null) return
      finishUpdaterCheck(checkId)
      if (updaterRequestId === checkId) updaterRequestId = null
      // The library keeps the last validated offer when nothing newer exists,
      // and a staged bundle is already armed in Squirrel.
      if (isRefreshingOffer()) return
      setState({ status: 'idle' })
    })

    autoUpdater.on('update-available', (info) => {
      const checkId = activeUpdaterCheckId
      if (checkId === null) return
      finishUpdaterCheck(checkId)
      if (updaterRequestId === checkId) updaterRequestId = null
      const channel = resolveUpdateChannel(currentVersion)
      const validOriginAssets =
        !originFeedConfigured ||
        (info.files.length > 0 &&
          info.files.every((file) => isReleaseAssetUrl(file.url, info.version, channel, platform)))
      const validCandidate =
        validOriginAssets && isValidUpdateCandidate(info.version, currentVersion)
      if (state.status === 'ready') {
        // Only a strictly newer validated release replaces the staged one; the
        // download reuses the update info this check just stored.
        const previousVersion = state.version ?? currentVersion
        if (
          !validCandidate ||
          !autoDownloadEnabled ||
          !isNewerVersion(info.version, previousVersion)
        ) {
          return
        }
        deps.events.record('update_check', { available: info.version, replacing: previousVersion })
        download(info.version)
        return
      }
      // An offer mirrors the feed's latest release, even after a rollback: the
      // library only keeps this check's update info, so Update would download
      // this version regardless of which one the offer displayed.
      if (state.status === 'available' && validCandidate && state.version === info.version) {
        return
      }
      // A blocked candidate also replaces the library's pending update info, so
      // an `available` offer from an earlier check is no longer safe to download.
      if (!validCandidate) {
        acceptedUpdateVersion = null
        autoUpdater.autoInstallOnAppQuit = false
        deps.events.record('update_blocked_version', {
          version: info.version,
          reason: validOriginAssets ? 'not-newer' : 'unusable-url',
        })
        setState({ status: 'idle' })
        return
      }
      acceptedUpdateVersion = info.version
      deps.events.record('update_check', { available: info.version })
      if (autoDownloadEnabled) {
        download(info.version)
      } else {
        setState({ status: 'available', version: info.version })
      }
    })

    autoUpdater.on('download-progress', (progress) => {
      if (state.status !== 'downloading') return
      setState({
        status: 'downloading',
        version: state.version,
        percent: Math.round(progress.percent),
      })
    })

    /** A verified update is installable: persist the checkpoint and offer the restart. */
    const markReady = (version: string) => {
      stagedVersion = version
      if (deps.installStatePath) {
        try {
          writeJsonFileAtomicallySync(deps.installStatePath, { version })
        } catch (error) {
          logger.warn('Could not persist update installation checkpoint', { error })
        }
      }
      deps.events.record('update_downloaded', { version })
      setState({ status: 'ready', version })
    }

    autoUpdater.on('update-downloaded', (info) => {
      if (state.status !== 'downloading') return
      // MacUpdater has replaced the native feed before emitting this event, and
      // NsisUpdater has replaced the cached installer.
      stagedVersion = null
      clearInstallState()
      if (
        acceptedUpdateVersion !== info.version ||
        !isValidUpdateCandidate(info.version, currentVersion)
      ) {
        acceptedUpdateVersion = null
        autoUpdater.autoInstallOnAppQuit = false
        deps.events.record('update_blocked_version', { version: info.version })
        setState({ status: 'idle' })
        return
      }
      acceptedUpdateVersion = null
      downloadCancellation = null
      autoUpdater.autoInstallOnAppQuit = true
      if (!platform.nativeStaging) {
        markReady(info.version)
        return
      }
      pendingStagingVersion = info.version
      setState({ status: 'downloading', version: info.version, percent: 100 })
    })

    const failNativeInstall = (error: unknown) => {
      installInFlight = false
      relaunchRequested = false
      stagedVersion = null
      acceptedUpdateVersion = null
      pendingStagingVersion = null
      deps.setRelaunchPending?.(false)
      autoUpdater.autoInstallOnAppQuit = false
      const message = getErrorMessage(error, 'unknown')
      logger.warn('Native update failed', { message })
      deps.events.record('update_error', { message })
      backOff()
      setState({ status: 'error', version: state.version })
    }

    if (platform.nativeStaging) {
      squirrelUpdater.on('update-downloaded', () => {
        const version = pendingStagingVersion
        if (version === null || state.status !== 'downloading') return
        pendingStagingVersion = null
        markReady(version)
      })

      // Network failures belong to their request promises; native errors invalidate staging.
      squirrelUpdater.on('error', (error) => {
        if (
          state.status !== 'downloading' &&
          state.status !== 'ready' &&
          !installInFlight &&
          !relaunchRequested
        ) {
          return
        }
        failNativeInstall(error)
      })
    } else {
      // Without a native stage, only launching the installer can fail here;
      // download and signature failures reject their request promises.
      autoUpdater.on('error', (error) => {
        if (!installInFlight && !relaunchRequested) return
        failNativeInstall(error)
      })
    }

    /**
     * Prefer the per-environment feed served by the configured origin; fall
     * back to the packaged GitHub feed when the origin doesn't serve one (an
     * older or partial deployment). The origin feed is channel-resolved
     * server-side, so the client always requests the plain platform manifest.
     *
     * The fallback is stable-only: prerelease (dev/staging) builds exist
     * solely on their origin feed, and the GitHub feed could only offer them
     * a stable prod-identity artifact their Squirrel identity can't apply —
     * so when the origin feed is down, a prerelease shell skips checking
     * rather than erroring on every cycle. Resolves to whether checks may run.
     */
    const probeOriginFeed =
      deps.probeOriginFeed ??
      (async (feedUrl: string) => {
        const response = await net.fetch(`${feedUrl}/${platform.manifest}`, {
          signal: AbortSignal.timeout(UPDATE_CHECK_TIMEOUT_MS),
        })
        if (response.ok) return true
        return response.status === 404 && response.headers.get(FEED_STATUS_HEADER) === 'no-release'
          ? 'no-release'
          : false
      })
    type FeedResolution = 'origin' | 'fallback' | 'no-release' | 'skip'
    let originFeedConfigured = false
    const resolveFeedForCheck = async (probeId: number): Promise<FeedResolution> => {
      if (originFeedConfigured) return 'origin'
      const feedUrl = feedUrlForOrigin(deps.appOrigin())
      const stableBuild = resolveUpdateChannel(currentVersion) === 'latest'
      if (!feedUrl) {
        return stableBuild ? 'fallback' : 'skip'
      }
      try {
        const availability = await probeOriginFeed(feedUrl)
        if (availability === 'no-release') {
          return 'no-release'
        }
        if (!availability) {
          throw new Error('feed responded non-OK')
        }
        if (activeProbeId !== probeId) return 'skip'
        autoUpdater.setFeedURL({ provider: 'generic', url: feedUrl, channel: 'latest' })
        setChannelWithoutDowngrades('latest')
        originFeedConfigured = true
        deps.events.record('update_feed', { url: feedUrl })
        return 'origin'
      } catch (error) {
        logger.warn(
          stableBuild
            ? 'Origin update feed unavailable; using default GitHub feed'
            : 'Origin update feed unavailable; prerelease build skips update checks',
          { feedUrl, message: getErrorMessage(error, 'unknown') }
        )
        return stableBuild ? 'fallback' : 'skip'
      }
    }
    const startUpdaterCheck = (interactive: boolean) => {
      if (updaterRequestId !== null) {
        if (interactive || state.status === 'checking') setState({ status: 'error' })
        return
      }
      const checkId = ++nextUpdaterCheckId
      activeUpdaterCheckId = checkId
      updaterRequestId = checkId
      updaterCheckTimeout = setTimeout(() => {
        if (activeUpdaterCheckId !== checkId) return
        finishUpdaterCheck(checkId)
        deps.events.record('update_error', { message: 'Update check timed out' })
        if (state.status === 'checking') setState({ status: 'error' })
      }, UPDATE_CHECK_TIMEOUT_MS)
      autoUpdater
        .checkForUpdates()
        .then(() => {
          if (updaterRequestId === checkId) updaterRequestId = null
          if (activeUpdaterCheckId !== checkId) return
          finishUpdaterCheck(checkId)
          if (state.status === 'checking') setState({ status: 'error' })
        })
        .catch((error) => {
          if (updaterRequestId === checkId) updaterRequestId = null
          if (activeUpdaterCheckId !== checkId) return
          finishUpdaterCheck(checkId)
          const message = getErrorMessage(error, 'unknown')
          logger.warn('Update check failed', { message })
          deps.events.record('update_error', { message })
          if (state.status === 'checking') setState({ status: 'error' })
        })
    }

    return {
      check(interactive = false) {
        if (state.status === 'downloading') return
        if (activeProbeId !== null || activeUpdaterCheckId !== null) {
          // Waits on the check already running: it publishes a terminal state
          // for a `checking` it finds, so the asker gets its real outcome.
          if (interactive && !isRefreshingOffer()) setState({ status: 'checking' })
          return
        }
        if (!interactive && Date.now() < retryNotBefore) return
        if (isRefreshingOffer()) {
          if (state.status === 'ready' && !canRefreshStagedUpdate()) return
        } else if (interactive) {
          setState({ status: 'checking' })
        }
        if (originFeedConfigured) {
          startUpdaterCheck(interactive)
          return
        }
        const probeId = ++nextProbeId
        activeProbeId = probeId
        probeTimeout = setTimeout(() => {
          if (activeProbeId !== probeId) return
          finishProbe(probeId)
          deps.events.record('update_error', { message: 'Update feed probe timed out' })
          if (state.status === 'checking') setState({ status: 'error' })
        }, UPDATE_CHECK_TIMEOUT_MS)
        void resolveFeedForCheck(probeId).then((feed) => {
          if (activeProbeId !== probeId) return
          finishProbe(probeId)
          if (feed === 'no-release') {
            if (state.status === 'checking') setState({ status: 'idle' })
            return
          }
          if (feed === 'skip') {
            if (state.status === 'checking') setState({ status: 'error' })
            return
          }
          startUpdaterCheck(interactive)
        })
      },
      advance() {
        if (acceptedUpdateVersion !== null) download(acceptedUpdateVersion)
      },
      install(options) {
        void installUnlessInterrupting(options)
      },
      setAutoDownload(enabled) {
        autoDownloadEnabled = enabled
      },
    }
  }

  const buildManualEngine = (): UpdateEngine => {
    const fetchManifest =
      deps.fetchManifest ??
      (async (url: string) => {
        const response = await net.fetch(url, {
          signal: AbortSignal.timeout(UPDATE_CHECK_TIMEOUT_MS),
        })
        return readUpdateManifest(response)
      })
    let downloadUrl: string | null = null
    let activeCheckId: number | null = null
    let nextCheckId = 0
    let checkTimeout: ReturnType<typeof setTimeout> | null = null

    /**
     * An offered download keeps being re-checked in the background, and only a
     * strictly newer release with a usable asset replaces it; failures and
     * equal versions leave the current offer untouched.
     */
    const doCheck = async () => {
      if (activeCheckId !== null) return
      const offeredVersion = state.status === 'available' ? state.version : undefined
      const refreshing = offeredVersion !== undefined
      const checkId = ++nextCheckId
      activeCheckId = checkId
      if (!refreshing) {
        downloadUrl = null
        setState({ status: 'checking', manual: true })
      }
      checkTimeout = setTimeout(() => {
        if (activeCheckId !== checkId) return
        activeCheckId = null
        checkTimeout = null
        deps.events.record('update_error', { message: 'Manual update check timed out' })
        if (!refreshing) setState({ status: 'error', manual: true })
      }, UPDATE_CHECK_TIMEOUT_MS)
      try {
        const feedUrl = feedUrlForOrigin(deps.appOrigin())
        const manifest = feedUrl ? await fetchManifest(`${feedUrl}/${platform.manifest}`) : null
        if (activeCheckId !== checkId) return
        const version = manifest ? (/^version:\s*(\S+)\s*$/m.exec(manifest)?.[1] ?? null) : null
        if (!manifest || !version || !isValidUpdateCandidate(version, currentVersion)) {
          if (!refreshing) setState({ status: 'idle', manual: true })
          return
        }
        if (refreshing && !isNewerVersion(version, offeredVersion)) return
        // The feed rewrites manifest urls to absolute GitHub asset URLs;
        // prefer the platform's most human-installable artifact (the dmg on
        // macOS).
        //
        // Filtered before selection, not just before opening: the manifest is
        // whatever the configured origin served, so `smb://…/x.dmg` or a bare
        // `file:///…` would otherwise pass the suffix test and be advertised as
        // an available update.
        const urls = Array.from(
          manifest.matchAll(/^\s*(?:-\s*)?url:\s*(\S+)\s*$/gm),
          (m) => m[1]
        ).filter((url) =>
          isReleaseAssetUrl(url, version, resolveUpdateChannel(currentVersion), platform)
        )
        const nextDownloadUrl =
          platform
            .artifactNames(version.replace(/^v/, ''))
            .map((name) => urls.find((url) => url.endsWith(`/${encodeURIComponent(name)}`)))
            .find((url) => url !== undefined) ??
          urls[0] ??
          null
        if (!nextDownloadUrl) {
          // 'error', not 'idle': a newer version demonstrably exists and cannot
          // be offered, so "Sim is up to date" would strand a user whose shell
          // the server's minimum-version gate is already blocking.
          logger.warn('Update manifest had no usable download url', {
            version,
            candidates: urls.length,
          })
          deps.events.record('update_blocked_version', { version, reason: 'unusable-url' })
          if (!refreshing) setState({ status: 'error', version: state.version, manual: true })
          return
        }
        downloadUrl = nextDownloadUrl
        deps.events.record('update_check', { available: version, manual: true })
        setState({ status: 'available', version, manual: true })
      } catch (error) {
        if (activeCheckId !== checkId) return
        logger.warn('Manual update check failed', { message: getErrorMessage(error, 'unknown') })
        if (!refreshing) setState({ status: 'error', version: state.version, manual: true })
      } finally {
        if (activeCheckId === checkId) {
          activeCheckId = null
          if (checkTimeout !== null) {
            clearTimeout(checkTimeout)
            checkTimeout = null
          }
        }
      }
    }

    const openDownload = () => {
      if (downloadUrl) {
        deps.events.record('update_manual_download', { url: downloadUrl })
        // Through openExternalSafe like every other external open in the app,
        // so the allowlist is enforced at the sink and not only where the url
        // was chosen. No loopback exemption: every legitimate asset is https.
        void openExternalSafe(downloadUrl)
      }
    }

    return {
      check: () => void doCheck(),
      advance: openDownload,
      install: openDownload,
      setAutoDownload: () => {},
    }
  }

  let engine: UpdateEngine | null = null
  let capability: SelfUpdateCapability | null = null
  let pendingAutoDownload: boolean | null = null
  let pendingInteractiveCheck = false

  const canSelfUpdate = deps.canSelfUpdate ?? (() => detectSelfUpdateCapability(platformName))
  void canSelfUpdate()
    .catch((error): SelfUpdateCapability => {
      logger.warn('Could not detect self-update capability; using manual updates', {
        message: getErrorMessage(error, 'unknown'),
      })
      return 'unsigned'
    })
    .then((detected) => {
      capability = detected
      const capable = detected === 'capable'
      if (detected === 'outside-applications' && deps.moveToApplicationsOffer) {
        void offerMoveToApplications(deps.getWindow, deps.moveToApplicationsOffer)
      }
      engine = capable ? buildAutoEngine() : buildManualEngine()
      if (!engine) {
        if (pendingInteractiveCheck) {
          pendingInteractiveCheck = false
          setState({ status: 'error' })
        }
        return
      }
      if (pendingAutoDownload !== null) {
        engine.setAutoDownload(pendingAutoDownload)
      }
      if (!capable) {
        deps.events.record('update_manual_mode', {})
      }
      if (pendingInteractiveCheck) {
        pendingInteractiveCheck = false
        engine.check(true)
      }
      const check = () => engine?.check()
      setTimeout(check, INITIAL_CHECK_DELAY_MS)
      setInterval(check, updateCheckIntervalMs(currentVersion))
    })

  return {
    setAutoDownload(enabled) {
      if (engine) {
        engine.setAutoDownload(enabled)
      } else {
        pendingAutoDownload = enabled
      }
    },
    getState: () => state,
    check() {
      if (state.status === 'checking' || state.status === 'downloading') {
        return
      }
      if (!engine) {
        pendingInteractiveCheck = true
        setState({ status: 'checking' })
        return
      }
      if (state.status === 'available') {
        engine.advance()
        return
      }
      engine.check(true)
    },
    install({ mandatory = false } = {}) {
      if (!engine) {
        return
      }
      if (state.status === 'ready') {
        engine.install({ mandatory })
        return
      }
      if (state.status === 'available' && state.manual) {
        engine.advance()
      }
    },
    onState(callback) {
      listeners.add(callback)
      return () => {
        listeners.delete(callback)
      }
    },
    getCapability: () => capability,
  }
}

/** Says why this shell updates by hand and what would make it update itself. */
function manualUpdateDetail(capability: SelfUpdateCapability | null): string {
  switch (capability) {
    case 'outside-applications':
      return 'The download opens in your browser. Move Sim to your Applications folder for automatic updates.'
    case 'read-only':
      return 'The download opens in your browser. Your account cannot change this copy of Sim, so an administrator needs to install the update.'
    default:
      return 'This build updates manually: the download opens in your browser.'
  }
}

/**
 * Menu-triggered manual check with user-visible feedback. A thin dialog layer
 * over the updater handle — it drives whichever pipeline initUpdater selected
 * (electron-updater or the manual feed poll), so a shell that can't
 * self-update gets a working "Download" dialog instead of a Squirrel error.
 */
export function checkForUpdatesInteractive(
  deps: Pick<UpdaterDeps, 'getWindow' | 'events'> & { handle: UpdaterHandle | null }
): void {
  if (!app.isPackaged) {
    void showShellDialog({
      type: 'info',
      message: 'Updates are only available in packaged builds',
    })
    return
  }
  const handle = deps.handle
  if (!handle) {
    return
  }
  const showDialog = (options: Electron.MessageBoxOptions) => {
    const win = deps.getWindow()
    return win ? showShellDialog(win, options) : showShellDialog(options)
  }

  if (handle.getState().disabledByPolicy) {
    void showDialog({
      type: 'info',
      message: 'Your organization manages Sim updates',
      detail: 'Ask your IT team for the newest version of Sim.',
    })
    return
  }
  deps.events.record('update_check', { manual: true })

  const settle = (state: DesktopUpdateState) => {
    switch (state.status) {
      case 'available': {
        const label = state.version ? `Sim ${state.version} is available` : 'An update is available'
        void showDialog({
          type: 'info',
          buttons: ['Download', 'Later'],
          defaultId: 0,
          cancelId: 1,
          message: label,
          detail: state.manual
            ? manualUpdateDetail(handle.getCapability())
            : 'The update downloads in the background and installs when you restart.',
        }).then(({ response }) => {
          if (response !== 0) {
            return
          }
          if (state.manual) {
            handle.install()
          } else {
            handle.check()
          }
        })
        return
      }
      case 'downloading':
        void showDialog({
          type: 'info',
          message: state.version ? `Downloading Sim ${state.version}…` : 'Downloading update…',
          detail: 'When it finishes, choose Restart to update in Sim, or quit Sim to install it.',
        })
        return
      case 'ready':
        // The user asked to check, not to restart: confirm before closing every window.
        void showDialog({
          type: 'info',
          buttons: ['Restart to Update', 'Later'],
          defaultId: 0,
          cancelId: 1,
          message: state.version
            ? `Sim ${state.version} is ready to install`
            : 'An update is ready to install',
          detail: 'Restart Sim now to finish updating, or it installs the next time you quit.',
        }).then(({ response }) => {
          if (response === 0) handle.install()
        })
        return
      case 'error':
        void showDialog({
          type: 'error',
          message: 'Could not check for updates',
          detail: 'Something went wrong reaching the update server. Try again later.',
        })
        return
      default:
        void showDialog({
          type: 'info',
          buttons: ['OK'],
          defaultId: 0,
          message: 'You’re up to date!',
          detail: `Sim ${app.getVersion()} is currently the newest version available.`,
        })
    }
  }

  const initial = handle.getState()
  // Already mid-pipeline (or an update already found): report it directly
  // instead of advancing the pipeline behind a "check" click.
  if (initial.status !== 'idle' && initial.status !== 'checking' && initial.status !== 'error') {
    settle(initial)
    return
  }

  let settled = false
  const finish = (state: DesktopUpdateState) => {
    if (settled) {
      return
    }
    settled = true
    clearTimeout(timeout)
    unsubscribe()
    settle(state)
  }
  const unsubscribe = handle.onState((state) => {
    if (state.status === 'checking') {
      return
    }
    finish(state)
  })
  const timeout = setTimeout(() => finish({ status: 'error' }), INTERACTIVE_FEEDBACK_TIMEOUT_MS)
  handle.check()
}
