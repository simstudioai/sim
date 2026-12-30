/**
 * Records meetings for whoever is signed in: one recorder and one outbox per account. What is
 * unsent waits for the account through the end of its session, but not through a sign-out or past
 * the next account.
 */
import { readdir, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import type {
  DesktopMeetingActionResult,
  DesktopMeetingNotice,
  DesktopMeetingPolicy,
  DesktopMeetingRecording,
  DesktopMeetingTrack,
  DesktopMeetingTranscriptEvent,
} from '@sim/desktop-bridge'
import { createLogger } from '@sim/logger'
import { sha256Hex } from '@sim/security/hash'
import { getErrorMessage } from '@sim/utils/errors'
import { sleep } from '@sim/utils/helpers'
import { generateId, isValidUuid } from '@sim/utils/id'
import { isRecordLike } from '@sim/utils/object'
import type { Session } from 'electron'
import { powerMonitor, powerSaveBlocker } from 'electron'
import { readFileWithinLimit, writeJsonFileAtomically } from '@/main/atomic-json-file'
import { createSleepBlocker } from '@/main/desktop-executor/sleep-blocker'
import { AccessWatch, type MeetingAccess } from '@/main/meetings/access'
import { putAudioOverNet } from '@/main/meetings/audio-uploader'
import { AudioVault } from '@/main/meetings/audio-vault'
import { createMeetingCapture } from '@/main/meetings/capture-window'
import {
  createMeetingClient,
  MeetingRequestError,
  type MeetingStart,
  type MeetingTarget,
  type RecordingPolicy,
  type SpeakerTurn,
} from '@/main/meetings/client'
import type { Organization } from '@/main/meetings/organizations'
import {
  createMeetingOutbox,
  type MeetingOutbox,
  UNSENT_LINE_LIFETIME_MS,
} from '@/main/meetings/outbox'
import { MeetingRecorder, type StartOptions } from '@/main/meetings/recorder'
import type { CallSurface } from '@/main/meetings/speaker-apps'
import { probeSession, readSessionAccount } from '@/main/session-lifecycle'
import type { Microphone } from '@/shared/meeting-capture'

const logger = createLogger('MeetingService')

const ACCOUNT_RETRY_MS = 30_000
const DAY_MS = 24 * 60 * 60_000
const QUIT_MS = 3_000
/** How long an answered reminder holds, if the recording then did not start at once. */
const CONSENT_HOLDS_MS = 2 * 60_000

interface MeetingServiceDeps {
  userDataPath: string
  origin: () => string
  appSession: () => Session
  /** As {@link AccessWatch} reads it. */
  readOrganizationId(sessionOrganizationId?: string | null): Promise<string | null>
  /** False while account data is being torn down or cannot be stored. */
  accountDataAvailable: () => boolean
  /** The organizations the person belongs to; none when they cannot be read. */
  readOrganizations(): Promise<Organization[]>
  /**
   * Reminds the person to tell the others; whether they chose to continue. Names the organization
   * the meeting will be kept in, when there is more than one it could be. `keepsAudio`: its audio
   * is kept until it has been transcribed again. `notPosted`: the organization has the notice
   * posted in the call's chat, and it could not be.
   */
  askConsent(
    signal: AbortSignal,
    organization: string | null,
    keepsAudio: boolean,
    notPosted: boolean
  ): Promise<boolean>
  /**
   * Posts the organization's notice in the call's chat, and says where, if it could. Once `signal`
   * aborts it posts nowhere further, though a post under way cannot be taken back.
   */
  postNotice(keepsAudio: boolean, signal: AbortSignal): Promise<CallSurface | undefined>
  onRecording(recording: DesktopMeetingRecording | null): void
  /** Sim has all of a meeting that is over, so its summary is on the way. */
  onSettled(meeting: MeetingTarget): void
  /** This person can now record meetings there, or nowhere. */
  onAccess(access: MeetingAccess | null): void
  onTranscript(event: DesktopMeetingTranscriptEvent): void
  /** The microphone chosen to hear the person through; null is this Mac's default. */
  microphone(): string | null
  /** The microphones this Mac has, as the recorder last saw them. */
  onMicrophones(microphones: Microphone[]): void
  /** Who the meeting app showed speaking since the last take; `final` ends those still open. */
  takeSpeakerTurns(meetingId: string, final: boolean): SpeakerTurn[]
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
  const audioDir = join(deps.userDataPath, 'meeting-audio')
  const vault = new AudioVault(audioDir)
  const devicePath = join(deps.userDataPath, 'meeting-recorder-device.json')
  const sleepBlocker = createSleepBlocker({ enabled: () => true, powerSaveBlocker })

  let account: Account | null = null
  /** The last account let go of, once no more of it is being written. */
  let released: Promise<void> = Promise.resolve()
  let deviceId: string | null = null
  let connecting: Promise<void> | null = null
  /** Whoever was being asked about may no longer be who is signed in. */
  let outdated = false
  let retryTimer: NodeJS.Timeout | null = null
  /** Goes up on sign-out, so an account being opened meanwhile is not. */
  let generation = 0

  /** The reminder on screen now, or the start it led to, while that is under way. */
  let asking: AbortController | null = null
  /** The reminder the person answered, held for a start that did not go through. Never a post. */
  let consent: { organizationId: string; until: number; options: StartOptions } | null = null

  const fetchInSession = (url: string, init: RequestInit) => deps.appSession().fetch(url, init)
  const client = createMeetingClient({ origin: deps.origin, fetch: fetchInSession })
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
    microphone: deps.microphone,
    onMicrophones: deps.onMicrophones,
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

  async function expire(): Promise<void> {
    try {
      for (const path of await outboxFiles()) {
        const found = await stat(path).catch(() => null)
        if (found && Date.now() - found.mtimeMs > UNSENT_LINE_LIFETIME_MS)
          await rm(path, { force: true })
      }
    } catch (error) {
      logger.error('Could not delete expired meeting lines', { error: getErrorMessage(error) })
    }
  }

  /** Deletes what other accounts have not sent, now that someone else is here. */
  async function deleteOthers(own: string): Promise<void> {
    for (const path of await outboxFiles()) {
      if (!path.startsWith(own)) await rm(path, { force: true })
    }
  }

  /** Stops what the account was doing. What it has not sent stays on disk for its return. */
  function letGo(): Promise<void> {
    const last = account
    account = null
    asking?.abort()
    consent = null
    if (last) {
      last.recorder.dispose()
      released = last.outbox.saved().then(() => last.outbox.close())
    }
    return released
  }

  async function openAccount(): Promise<void> {
    if (!deps.accountDataAvailable()) return
    const opening = generation
    const origin = deps.origin()
    const signedIn = await readSessionAccount(deps.appSession(), origin)
    if (opening !== generation) return
    if (!signedIn) {
      // Offline, perhaps. A sign-in is noticed by its cookie instead.
      if ((await probeSession(deps.appSession(), origin)) !== 'invalid') refreshLater()
      return
    }
    const { userId } = signedIn
    const same = account?.userId === userId && account.origin === origin
    if (same && !account?.recorder.isSignedOut()) return
    await letGo()
    deviceId ??= await readDeviceId()
    const key = sha256Hex(`${origin}\n${userId}`)
    const path = join(outboxDir, `${key}.json`)
    await deleteOthers(path)
    const outbox = createMeetingOutbox(path)
    await outbox.load()
    if (opening !== generation) {
      await outbox.close()
      return
    }
    const recorder: MeetingRecorder = new MeetingRecorder({
      client: createMeetingClient({
        origin: () => origin,
        async fetch(url, init) {
          // The session may be someone else's by now, whose name nothing of this may go out under.
          await connecting
          if (account?.recorder !== recorder) throw new Error('Signed out')
          return fetchInSession(url, init)
        },
      }),
      outbox,
      capture,
      audio: { vault, put: putAudioOverNet },
      deviceId,
      async isSignedOut() {
        const signedOut = (await probeSession(deps.appSession(), origin)) === 'invalid'
        // Should that be wrong, no sign-in will say so.
        if (signedOut) refreshLater()
        return signedOut
      },
      onState: (recording) => {
        sleepBlocker.setBusy(recording?.phase === 'recording')
        deps.onRecording(recording)
      },
      onSettled: deps.onSettled,
      onTranscript: deps.onTranscript,
      takeSpeakerTurns: deps.takeSpeakerTurns,
    })
    account = { userId, origin, recorder, outbox }
    recorder.restore()
    void access.check(signedIn.organizationId)
  }

  function refreshLater(): void {
    retryTimer ??= setTimeout(() => {
      retryTimer = null
      void refreshAccount()
    }, ACCOUNT_RETRY_MS)
  }

  /** Ends any recording, and lets go of whoever was signed in. */
  async function forgetSession(): Promise<void> {
    generation += 1
    outdated = false
    if (retryTimer) clearTimeout(retryTimer)
    retryTimer = null
    access.clear()
    await letGo()
    await connecting
  }

  async function connect(): Promise<void> {
    do {
      outdated = false
      await openAccount().catch((error: unknown) =>
        logger.error('Could not open the meeting recorder', { error: getErrorMessage(error) })
      )
    } while (outdated)
    connecting = null
  }

  /** Follows whoever is signed in now. */
  function refreshAccount(): Promise<void> {
    if (connecting) outdated = true
    connecting ??= connect()
    return connecting
  }

  async function readPolicy(
    organizationId: string
  ): Promise<{ canRecord: boolean } & RecordingPolicy> {
    try {
      return { canRecord: true, ...(await client.readRecordingPolicy(organizationId)) }
    } catch (error) {
      const refused = error instanceof MeetingRequestError && !error.transient
      // Unknown means reminding people and keeping no audio; whether they may record, Sim says
      // again when they start.
      return { canRecord: !refused, callNotice: 'remind', keepsAudio: false }
    }
  }

  /**
   * Runs `begin` once the others in the call were told as the organization says: by a notice Sim
   * posted in the call's chat, or by the person, once they answered the consent reminder.
   */
  async function withConsent(
    recorder: MeetingRecorder,
    organizationId: string,
    begin: (options: StartOptions) => Promise<DesktopMeetingActionResult>
  ): Promise<DesktopMeetingActionResult> {
    if (asking || recorder.isRecording()) return { ok: false, reason: 'already_recording' }
    const reminder = new AbortController()
    // Held until the recording has begun or failed to, so a second Record meanwhile posts nothing.
    asking = reminder
    try {
      let options: StartOptions = {}
      const held = consent?.organizationId === organizationId && Date.now() < consent.until
      if (held && consent) {
        options = consent.options
      } else {
        const { canRecord, callNotice, keepsAudio } = await readPolicy(organizationId)
        if (!canRecord) return { ok: false, reason: 'access_removed' }
        // The audio is kept only as the people in the meeting were told.
        options = { keepAudio: keepsAudio }
        if (callNotice === 'post') {
          options.callNoticePostedIn = await deps.postNotice(keepsAudio, reminder.signal)
          // Signed out, or someone else in, while it was posted: their recording is not started.
          if (account?.recorder !== recorder) return { ok: false, reason: 'cancelled' }
        }
        if (callNotice !== 'off' && !options.callNoticePostedIn) {
          const organizations = await deps.readOrganizations()
          const name =
            organizations.length > 1
              ? (organizations.find(({ id }) => id === organizationId)?.name ?? null)
              : null
          const notPosted = callNotice === 'post'
          if (!(await deps.askConsent(reminder.signal, name, keepsAudio, notPosted))) {
            return { ok: false, reason: 'cancelled' }
          }
        }
        // A post was for one call only, so any later start, a takeover included, posts again: the
        // call may have changed, and telling people twice beats not telling them.
        consent = options.callNoticePostedIn
          ? null
          : { organizationId, until: Date.now() + CONSENT_HOLDS_MS, options }
      }
      // Signed out, or someone else in, while it was being asked.
      if (account?.recorder !== recorder) return { ok: false, reason: 'cancelled' }
      const result = await begin(options)
      if (result.ok) consent = null
      return result
    } finally {
      if (asking === reminder) asking = null
    }
  }

  return {
    start(): void {
      powerMonitor.on('suspend', () => account?.recorder.suspend())
      powerMonitor.on('resume', () => account?.recorder.wake())
      setInterval(() => void expire(), DAY_MS)
      // Their keys went with the run that wrote them.
      void vault.wipeAll()
      void expire().then(refreshAccount)
    },
    refreshAccount,
    async readPolicy(organizationId: string): Promise<DesktopMeetingPolicy> {
      const { canRecord } = await readPolicy(organizationId)
      // Meetings may have been turned on since this app last asked, and heard no.
      if (canRecord && access.current?.organizationId !== organizationId) void access.check()
      return { canRecord }
    },
    access: () => access.current,
    isRecording: () => account?.recorder.isRecording() ?? false,
    getRecording: () => account?.recorder.state() ?? null,
    /** The meeting being heard now, and how far in it is. */
    hearing: () => account?.recorder.hearing() ?? null,
    async record(input: MeetingStart): Promise<DesktopMeetingActionResult> {
      await refreshAccount()
      if (account && !account.recorder.isSignedOut()) {
        const { recorder } = account
        return withConsent(recorder, input.organizationId, (options) =>
          recorder.start(input, options)
        )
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
      return withConsent(recorder, recording.organizationId, (options) => recorder.resume(options))
    },
    pause: () => account?.recorder.pause(),
    stop: (notice: DesktopMeetingNotice | null = null) => account?.recorder.stop(notice),
    readSummaryState: client.readSummaryState,
    listUpcomingEvents: client.listUpcomingEvents,
    flush: () => account?.recorder.flush(),
    keepRecording: () => account?.recorder.keepRecording(),
    askStillRecording: () => account?.recorder.askStillRecording(),
    callWentOn: () => account?.recorder.callWentOn(),
    retryTrack: (track: DesktopMeetingTrack) => account?.recorder.retryTrack(track),
    switchMicrophone: capture.switchMicrophone,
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
      // Nothing can read it once this run is over.
      await vault.discardAll()
    },
    /** The session is over, as it may be by itself: what is unsent stays for the person's return. */
    sessionEnded: forgetSession,
    /** The person signed out: deletes everything unsent, whoever's it is. */
    async signOut(): Promise<void> {
      await forgetSession()
      await rm(outboxDir, { recursive: true, force: true })
      await vault.discardAll()
      await rm(audioDir, { recursive: true, force: true })
    },
  }
}

export type MeetingService = ReturnType<typeof createMeetingService>
