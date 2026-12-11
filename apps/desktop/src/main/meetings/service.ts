/**
 * Records meetings for whoever is signed in: one recorder and one outbox per account, let go of
 * when the account changes and deleted when it signs out.
 */
import { createHash } from 'node:crypto'
import { readdir, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import type {
  DesktopMeetingActionResult,
  DesktopMeetingPolicy,
  DesktopMeetingRecording,
  DesktopMeetingStart,
  DesktopMeetingTrack,
  DesktopMeetingTranscriptEvent,
} from '@sim/desktop-bridge'
import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { generateId, isValidUuid } from '@sim/utils/id'
import { isRecordLike } from '@sim/utils/object'
import type { Session } from 'electron'
import { powerMonitor, powerSaveBlocker } from 'electron'
import { readFileWithinLimit, writeJsonFileAtomically } from '@/main/atomic-json-file'
import { createSleepBlocker } from '@/main/desktop-executor/sleep-blocker'
import { createMeetingCapture } from '@/main/meetings/capture-window'
import { createMeetingClient, MeetingRequestError } from '@/main/meetings/client'
import {
  createMeetingOutbox,
  type MeetingOutbox,
  UNSENT_LINE_LIFETIME_MS,
} from '@/main/meetings/outbox'
import { MeetingRecorder } from '@/main/meetings/recorder'
import { probeSession, readSessionUserId } from '@/main/session-lifecycle'

const logger = createLogger('MeetingService')

const ACCOUNT_RETRY_MS = 30_000

interface MeetingServiceDeps {
  userDataPath: string
  origin: () => string
  appSession: () => Session
  /** False while account data is being torn down or cannot be stored. */
  accountDataAvailable: () => boolean
  onRecording(recording: DesktopMeetingRecording | null): void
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

  const capture = createMeetingCapture({
    onEvent: (event) => account?.recorder.heard(event),
    onCrash: () => account?.recorder.captureCrashed(),
    openSpeechSession: async (track) => (await account?.recorder.openSpeechSession(track)) ?? null,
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
      client: createMeetingClient({
        origin: () => origin,
        fetch: (url, init) => deps.appSession().fetch(url, init),
      }),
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
      const client = createMeetingClient({
        origin: deps.origin,
        fetch: (url, init) => deps.appSession().fetch(url, init),
      })
      try {
        return {
          canRecord: true,
          consentReminder: await client.readConsentReminder(organizationId),
        }
      } catch (error) {
        const forbidden = error instanceof MeetingRequestError && error.failure === 'forbidden'
        // Unknown means reminding people; whether they may record, Sim says again when they start.
        return { canRecord: !forbidden, consentReminder: true }
      }
    },
    isRecording: () => account?.recorder.isRecording() ?? false,
    getRecording: () => account?.recorder.state() ?? null,
    async record(input: DesktopMeetingStart): Promise<DesktopMeetingActionResult> {
      await refreshAccount()
      if (account) return account.recorder.start(input)
      const session = await probeSession(deps.appSession(), deps.origin())
      return { ok: false, reason: session === 'invalid' ? 'signed_out' : 'offline' }
    },
    async resume(): Promise<DesktopMeetingActionResult> {
      return account?.recorder.resume() ?? { ok: false, reason: 'not_resumable' }
    },
    pause: () => account?.recorder.pause(),
    stop: () => account?.recorder.stop(),
    keepRecording: () => account?.recorder.keepRecording(),
    retryTrack: (track: DesktopMeetingTrack) => account?.recorder.retryTrack(track),
    /** Ends any recording and deletes everything unsent, whoever's it is. */
    async signOut(): Promise<void> {
      generation += 1
      if (retryTimer) clearTimeout(retryTimer)
      retryTimer = null
      await letGo()
      await connecting
      await rm(outboxDir, { recursive: true, force: true })
    },
  }
}

export type MeetingService = ReturnType<typeof createMeetingService>
