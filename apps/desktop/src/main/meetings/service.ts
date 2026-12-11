/**
 * Records meetings for whoever is signed in: one recorder and one outbox per account, let go of
 * when the account changes and deleted when it signs out.
 */
import { createHash } from 'node:crypto'
import { readdir, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import type {
  DesktopMeetingActionResult,
  DesktopMeetingNotice,
  DesktopMeetingPolicy,
  DesktopMeetingRecording,
  DesktopMeetingStart,
  DesktopMeetingTrack,
  DesktopMeetingTranscriptEvent,
} from '@sim/desktop-bridge'
import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { sleep } from '@sim/utils/helpers'
import { generateId, isValidUuid } from '@sim/utils/id'
import { isRecordLike } from '@sim/utils/object'
import type { Session } from 'electron'
import { powerMonitor, powerSaveBlocker } from 'electron'
import { readFileWithinLimit, writeJsonFileAtomically } from '@/main/atomic-json-file'
import { createSleepBlocker } from '@/main/desktop-executor/sleep-blocker'
import { AccessWatch, type MeetingAccess } from '@/main/meetings/access'
import { createMeetingCapture } from '@/main/meetings/capture-window'
import { createMeetingClient, MeetingRequestError } from '@/main/meetings/client'
import type { Organization } from '@/main/meetings/organizations'
import {
  createMeetingOutbox,
  type MeetingOutbox,
  UNSENT_LINE_LIFETIME_MS,
} from '@/main/meetings/outbox'
import { MeetingRecorder } from '@/main/meetings/recorder'
import { probeSession, readSessionUserId } from '@/main/session-lifecycle'

const logger = createLogger('MeetingService')

const ACCOUNT_RETRY_MS = 30_000
const QUIT_MS = 3_000
/** How long an answered reminder holds, if the recording then did not start at once. */
const CONSENT_HOLDS_MS = 2 * 60_000

interface MeetingServiceDeps {
  userDataPath: string
  origin: () => string
  appSession: () => Session
  /** The organization the person is in, or null when they are in none or it cannot be known. */
  readOrganizationId(): Promise<string | null>
  /** False while account data is being torn down or cannot be stored. */
  accountDataAvailable: () => boolean
  /** The organizations the person belongs to; none when they cannot be read. */
  readOrganizations(): Promise<Organization[]>
  /**
   * Reminds the person to tell the others; whether they chose to continue. Names the organization
   * the meeting will be kept in, when there is more than one it could be.
   */
  askConsent(signal: AbortSignal, organization: string | null): Promise<boolean>
  onRecording(recording: DesktopMeetingRecording | null): void
  /** This person can now record meetings there, or nowhere. */
  onAccess(access: MeetingAccess | null): void
  onTranscript(event: DesktopMeetingTranscriptEvent): void
}

interface Account {
  userId: string
  origin: string
  recorder: MeetingRecorder
  outbox: MeetingOutbox
}

/** Picks up after the last run, and follows the Mac through sleep. */
export function createMeetingService(deps: MeetingServiceDeps) {
  const outboxDir = join(deps.userDataPath, 'meetings')
  const devicePath = join(deps.userDataPath, 'meeting-recorder-device.json')
  const sleepBlocker = createSleepBlocker({ enabled: () => true, powerSaveBlocker })

  let account: Account | null = null
  let deviceId: string | null = null
  let connecting: Promise<void> | null = null
  let retryTimer: NodeJS.Timeout | null = null
  /** Goes up on sign-out, so an account being opened meanwhile is not. */
  let generation = 0

  /** The reminder on screen now. */
  let asking: AbortController | null = null
  let consent: { organizationId: string; until: number } | null = null

  const client = createMeetingClient({
    origin: deps.origin,
    fetch: (url, init) => deps.appSession().fetch(url, init),
  })
  const access = new AccessWatch({
    readOrganizationId: deps.readOrganizationId,
    client,
    isRecording: () => account?.recorder.isRecording() ?? false,
    onChange: deps.onAccess,
  })

  const capture = createMeetingCapture({
    onEvent: (event) => account?.recorder.heard(event),
    onCrash: () => account?.recorder.captureCrashed(),
    openSpeechSession: async (track) =>
      (await account?.recorder.openSpeechSession(track)) ?? { retryAfterMs: null },
  })

  /** Names this install to Sim, which lets only the Mac that recorded a meeting resume it. */
  async function readDeviceId(): Promise<string> {
    try {
      const saved: unknown = JSON.parse((await readFileWithinLimit(devicePath, 4_096)).toString())
      if (isRecordLike(saved) && typeof saved.deviceId === 'string' && isValidUuid(saved.deviceId))
        return saved.deviceId
    } catch (error) {
      if (!isRecordLike(error) || error.code !== 'ENOENT') {
        logger.warn('Could not read the recorder id', { error: getErrorMessage(error) })
      }
    }
    const created = generateId()
    await writeJsonFileAtomically(devicePath, { deviceId: created }).catch((error: unknown) =>
      logger.warn('Could not save the recorder id', { error: getErrorMessage(error) })
    )
    return created
  }

  /** The unsent lines of every account, and whatever a crash left of writing them. */
  async function outboxFiles(): Promise<string[]> {
    const names = await readdir(outboxDir).catch(() => [])
    return names.map((name) => join(outboxDir, name))
  }

  async function deleteExpired(): Promise<void> {
    for (const path of await outboxFiles()) {
      const { mtimeMs } = await stat(path)
      if (Date.now() - mtimeMs > UNSENT_LINE_LIFETIME_MS) await rm(path, { force: true })
    }
  }

  /** Stops what the account was doing. What it has not sent stays on disk for its return. */
  async function letGo(): Promise<void> {
    const last = account
    account = null
    asking?.abort()
    consent = null
    if (!last) return
    last.recorder.dispose()
    await last.outbox.saved()
    await last.outbox.close()
  }

  async function openAccount(): Promise<void> {
    if (!deps.accountDataAvailable()) return
    const opening = generation
    const origin = deps.origin()
    const userId = await readSessionUserId(deps.appSession(), origin)
    if (opening !== generation) return
    if (!userId) {
      // Offline, perhaps with lines to send. A sign-in is noticed by its cookie instead.
      if ((await outboxFiles()).length === 0) return
      if ((await probeSession(deps.appSession(), origin)) === 'invalid') return
      retryTimer ??= setTimeout(() => {
        retryTimer = null
        void refreshAccount()
      }, ACCOUNT_RETRY_MS)
      return
    }
    if (account?.userId === userId && account.origin === origin) return
    await letGo()
    deviceId ??= await readDeviceId()
    const key = createHash('sha256').update(`${origin}\n${userId}`).digest('hex')
    const outbox = createMeetingOutbox(join(outboxDir, `${key}.json`))
    await outbox.load()
    if (opening !== generation) {
      await outbox.close()
      return
    }
    const recorder = new MeetingRecorder({
      client,
      outbox,
      capture,
      deviceId,
      isSignedOut: async () => (await probeSession(deps.appSession(), origin)) === 'invalid',
      onState: (recording) => {
        sleepBlocker.setBusy(recording?.phase === 'recording')
        deps.onRecording(recording)
      },
      onTranscript: deps.onTranscript,
    })
    account = { userId, origin, recorder, outbox }
    recorder.restore()
    void access.check()
  }

  /** Follows whoever is signed in now. */
  function refreshAccount(): Promise<void> {
    connecting ??= openAccount()
      .catch((error: unknown) =>
        logger.error('Could not open the meeting recorder', { error: getErrorMessage(error) })
      )
      .finally(() => {
        connecting = null
      })
    return connecting
  }

  async function readPolicy(
    organizationId: string
  ): Promise<{ canRecord: boolean; consentReminder: boolean }> {
    try {
      return { canRecord: true, consentReminder: await client.readConsentReminder(organizationId) }
    } catch (error) {
      const refused = error instanceof MeetingRequestError && !error.transient
      // Unknown means reminding people; whether they may record, Sim says again when they start.
      return { canRecord: !refused, consentReminder: true }
    }
  }

  /** Runs `begin` once the person has answered the consent reminder, if there is one to answer. */
  async function withConsent(
    recorder: MeetingRecorder,
    organizationId: string,
    begin: () => Promise<DesktopMeetingActionResult>
  ): Promise<DesktopMeetingActionResult> {
    if (asking || recorder.isRecording()) return { ok: false, reason: 'already_recording' }
    const reminder = new AbortController()
    asking = reminder
    try {
      const held = consent?.organizationId === organizationId && Date.now() < consent.until
      if (!held) {
        const { canRecord, consentReminder } = await readPolicy(organizationId)
        if (!canRecord) return { ok: false, reason: 'access_removed' }
        if (consentReminder) {
          const organizations = await deps.readOrganizations()
          const name =
            organizations.length > 1
              ? (organizations.find(({ id }) => id === organizationId)?.name ?? null)
              : null
          if (!(await deps.askConsent(reminder.signal, name))) {
            return { ok: false, reason: 'cancelled' }
          }
        }
        consent = { organizationId, until: Date.now() + CONSENT_HOLDS_MS }
      }
    } finally {
      if (asking === reminder) asking = null
    }
    // Signed out, or someone else in, while it was being asked.
    if (account?.recorder !== recorder) return { ok: false, reason: 'cancelled' }
    const result = await begin()
    if (result.ok) consent = null
    return result
  }

  return {
    start(): void {
      powerMonitor.on('suspend', () => account?.recorder.suspend())
      powerMonitor.on('resume', () => account?.recorder.wake())
      void deleteExpired()
        .catch((error: unknown) =>
          logger.error('Could not delete expired meeting lines', { error: getErrorMessage(error) })
        )
        .then(refreshAccount)
    },
    refreshAccount,
    async readPolicy(organizationId: string): Promise<DesktopMeetingPolicy> {
      const { canRecord } = await readPolicy(organizationId)
      return { canRecord }
    },
    access: () => access.current,
    isRecording: () => account?.recorder.isRecording() ?? false,
    getRecording: () => account?.recorder.state() ?? null,
    async record(input: DesktopMeetingStart): Promise<DesktopMeetingActionResult> {
      await refreshAccount()
      if (account) {
        const { recorder } = account
        return withConsent(recorder, input.organizationId, () => recorder.start(input))
      }
      const session = await probeSession(deps.appSession(), deps.origin())
      return { ok: false, reason: session === 'invalid' ? 'signed_out' : 'offline' }
    },
    async resume(): Promise<DesktopMeetingActionResult> {
      const recorder = account?.recorder
      const recording = recorder?.state()
      if (!recorder || !recording) return { ok: false, reason: 'not_resumable' }
      if (recording.phase !== 'stopped') return recorder.resume()
      if (!recording.resumableUntil) return { ok: false, reason: 'not_resumable' }
      return withConsent(recorder, recording.organizationId, () => recorder.resume())
    },
    pause: () => account?.recorder.pause(),
    stop: (notice: DesktopMeetingNotice | null = null) => account?.recorder.stop(notice),
    flush: () => account?.recorder.flush(),
    keepRecording: () => account?.recorder.keepRecording(),
    askStillRecording: () => account?.recorder.askStillRecording(),
    callWentOn: () => account?.recorder.callWentOn(),
    retryTrack: (track: DesktopMeetingTrack) => account?.recorder.retryTrack(track),
    /** Whether a recording is under way, or still being put away. */
    hasUnfinished(): boolean {
      const phase = account?.recorder.state()?.phase
      return phase !== undefined && phase !== 'stopped'
    },
    /** Ends any recording before Sim quits, so far as that takes no more than a moment. */
    async quit(): Promise<void> {
      if (!account) return
      const { recorder, outbox } = account
      const ended = recorder.stop().then(() => outbox.saved())
      await Promise.race([ended, sleep(QUIT_MS)])
    },
    /** Ends any recording and deletes everything unsent, whoever's it is. */
    async signOut(): Promise<void> {
      generation += 1
      if (retryTimer) clearTimeout(retryTimer)
      retryTimer = null
      access.clear()
      await letGo()
      await connecting
      await rm(outboxDir, { recursive: true, force: true })
    },
  }
}

export type MeetingService = ReturnType<typeof createMeetingService>
