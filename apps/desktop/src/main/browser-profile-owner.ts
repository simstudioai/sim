import { createLogger } from '@sim/logger'
import { sleep } from '@sim/utils/helpers'
import type { ConfigStore } from '@/main/config'

const logger = createLogger('BrowserProfileOwner')

type OwnerConfig = Pick<ConfigStore, 'get' | 'set' | 'flush'>

/** Waits before reading the account again after a sign-in check could not read it. */
const UNREADABLE_ACCOUNT_RETRY_MS = [1_000, 3_000] as const
/** How soon using a held browser reads the account again, so a server that is down is not polled. */
const HELD_RECHECK_INTERVAL_MS = 5_000

/**
 * Who the built-in browser's profile (site sign-ins, saved passwords, saved
 * tabs) belongs to. A session that ends by itself keeps the profile for its
 * owner, as Chrome pauses rather than wipes an expired profile; the profile is
 * wiped on an explicit sign-out, and before anyone else uses it.
 *
 * Stored as the owner's user id; `null` once disowned by a sign-out, so a wipe
 * interrupted by a crash is repeated at the next sign-in. Absent on a profile
 * from before ownership was recorded, which the person signed in now adopts.
 */
function readOwner(config: OwnerConfig): string | null | undefined {
  const owner = config.get('browserProfileOwner')
  if (owner === undefined) return undefined
  return typeof owner === 'string' && owner.length > 0 ? owner : null
}

/** Throws when the markers do not reach disk: they are what a crash leaves the next launch. */
function write(config: OwnerConfig, owner: string | null | undefined, awaitsOwner: boolean): void {
  config.set('browserProfileOwner', owner)
  config.set('browserProfileAwaitsOwner', awaitsOwner || undefined)
  if (!config.flush()) throw new Error('Could not persist who the browser profile belongs to')
}

/** Whether a session that ended by itself may leave the profile for its owner to come back to. */
export function browserProfileHasOwner(config: OwnerConfig): boolean {
  return typeof readOwner(config) === 'string'
}

/**
 * Keeps the profile shut for its owner, after their session ended by itself or
 * while a new session cannot be read, until a sign-in proves who is back. Only
 * for a profile that has an owner: one without would stay shut for no one.
 */
export function holdBrowserProfileForOwner(config: OwnerConfig): void {
  write(config, readOwner(config), true)
}

/**
 * Marks the profile as no one's, and shut, before a sign-out wipes it: if the
 * wipe fails or the app dies first, nobody can open it and the next sign-in
 * wipes it.
 */
export function disownBrowserProfile(config: OwnerConfig): void {
  write(config, null, true)
}

/**
 * Binds the profile to whoever is signed in now (`null` when that could not be
 * read), wiping it first when it is someone else's or was signed out of. An
 * account that cannot be read changes nothing: a held profile stays held, and
 * shut, until a check reads who it is. A failed wipe leaves it disowned and
 * held, so it stays shut and the next check tries again.
 */
export async function followBrowserProfileOwner(
  config: OwnerConfig,
  userId: string | null,
  clearProfile: () => Promise<void>
): Promise<void> {
  const owner = readOwner(config)
  const awaitsOwner = config.get('browserProfileAwaitsOwner') === true
  if (userId !== null && owner === userId) {
    if (awaitsOwner) write(config, owner, false)
    return
  }
  if (owner === undefined) {
    if (userId !== null) write(config, userId, false)
    return
  }
  // Only a profile signed out of is wiped for someone who cannot be read.
  if (userId === null && owner !== null) return
  logger.info('Clearing the built-in browser for a different account')
  try {
    await clearProfile()
  } catch (error) {
    // Still held from whoever signed in: the gate stays shut and the next check wipes again.
    write(config, null, true)
    throw error
  }
  // Emptied for someone unknown, it is as good as new: whoever is read next adopts it.
  write(config, userId ?? undefined, false)
}

export interface BrowserProfileGate {
  /**
   * Checks who is signed in against the profile's owner; see
   * {@link followBrowserProfileOwner}. Checks run one at a time. A check for a
   * new session token shuts the gate until it settles: a sign-in can replace
   * the account without a sign-out first. The launch check does not, since the
   * owner was settled for the session the app last ran with, unless a quit
   * interrupted a shutting check, which it then finishes as one.
   */
  follow(options?: { shut?: boolean }): Promise<void>
  /**
   * Whether the profile may be used: `true` at once unless a shutting check is
   * under way or the profile is held for its owner, otherwise once every check
   * settles. A held profile stays shut until the owner is confirmed or it is
   * wiped, so whoever signs in next never sees a page, cookie or password of
   * the previous owner's. A shutting check makes up to three account reads, a
   * few seconds apart, plus any check queued ahead of it; an account it still
   * cannot read holds a profile that has an owner and closes its pages. Asking
   * while held reads the account again, at most every few seconds.
   */
  ready(): true | Promise<boolean>
}

/**
 * The one gate every way into the built-in browser passes: the browser IPC
 * channels and the background executor's browser tools.
 */
export function createBrowserProfileGate(deps: {
  config: OwnerConfig
  /** Who is signed in; `undefined` when nobody is, `null` when that could not be read. */
  readUser: () => Promise<string | null | undefined>
  /** Whether a sign-out is under way, which owns the profile until it ends. */
  signingOut: () => boolean
  clearProfile: () => Promise<void>
  /** Closes the browser's open pages, which a profile held for its owner must not leave on screen. */
  closeBrowser: () => void
}): BrowserProfileGate {
  let checks: Promise<void> = Promise.resolve()
  let pendingChecks = 0
  let shuttingChecks = 0
  let lastCheckedAt = 0
  const held = () => deps.config.get('browserProfileAwaitsOwner') === true
  /** On disk only for a quit mid-check: in memory, `shuttingChecks` already keeps the gate shut. */
  const markShuttingCheck = (pending: boolean) => {
    deps.config.set('browserProfileCheckPending', pending || undefined)
    if (!deps.config.flush()) logger.warn('Could not persist a built-in browser account check')
  }
  const follow: BrowserProfileGate['follow'] = ({ shut = true } = {}) => {
    const shuts = shut || deps.config.get('browserProfileCheckPending') === true
    pendingChecks++
    if (shuts && shuttingChecks++ === 0) markShuttingCheck(true)
    checks = checks
      .then(async () => {
        if (deps.signingOut()) return
        let userId = await deps.readUser()
        for (const delayMs of shuts ? UNREADABLE_ACCOUNT_RETRY_MS : []) {
          if (userId !== null) break
          await sleep(delayMs)
          userId = await deps.readUser()
        }
        if (userId === undefined || deps.signingOut()) return
        // A new session nobody can name stays out of an owner's profile; one with no owner stays open.
        if (userId === null && shuts && browserProfileHasOwner(deps.config)) {
          try {
            holdBrowserProfileForOwner(deps.config)
          } finally {
            deps.closeBrowser()
          }
        }
        await followBrowserProfileOwner(deps.config, userId, deps.clearProfile)
      })
      .catch((error: unknown) =>
        logger.error('Could not settle who the built-in browser belongs to', { error })
      )
      .finally(() => {
        pendingChecks--
        if (shuts && --shuttingChecks === 0) markShuttingCheck(false)
        lastCheckedAt = Date.now()
      })
    return checks
  }
  /** Waits out every check, including any queued while waiting, so none is answered early. */
  const settled = async (): Promise<boolean> => {
    let last: Promise<void>
    do {
      last = checks
      await last
    } while (last !== checks)
    return !held()
  }
  return {
    follow,
    ready() {
      if (shuttingChecks === 0 && !held()) return true
      const sinceLastCheck = Date.now() - lastCheckedAt
      // A clock stepped back reads as negative, which must not hold off rereading for that long.
      if (
        pendingChecks === 0 &&
        (sinceLastCheck < 0 || sinceLastCheck >= HELD_RECHECK_INTERVAL_MS)
      ) {
        void follow({ shut: false })
      }
      return settled()
    },
  }
}
