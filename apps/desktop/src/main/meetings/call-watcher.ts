import type { AudioUser } from '@/main/meetings/audio-use'

/** A browser or app uses the microphone this long before it counts as a call. */
const CALL_AFTER_MS = 5_000
/** A call is over once its app has neither listened nor played anything for this long. */
const OVER_AFTER_MS = 60_000
/** An app that quit is given this long to come back, as one that crashed does. */
const QUIT_AFTER_MS = 10_000
/** With the microphone let go this long but sound still playing, a call may be over. */
const QUIET_AFTER_MS = 60_000
/** A recording is of a call when the call's app used the microphone this long during it. */
const RECORDED_AFTER_MS = 60_000

/** The apps people take calls in, by bundle id; one's helpers and variants begin with it. */
const CALL_APPS: readonly (readonly [bundleId: string, name: string])[] = [
  ['us.zoom.xos', 'Zoom'],
  ['com.microsoft.teams2', 'Microsoft Teams'],
  ['com.microsoft.teams', 'Microsoft Teams'],
  ['com.tinyspeck.slackmacgap', 'Slack'],
  ['cisco-systems.spark', 'Webex'],
  ['com.webex.meetingmanager', 'Webex'],
  ['com.apple.facetime', 'FaceTime'],
  ['com.apple.avconferenced', 'FaceTime'],
  ['com.google.chrome', 'Google Chrome'],
  ['com.apple.safari', 'Safari'],
  ['com.apple.webkit.gpu', 'Safari'],
  ['org.mozilla.firefox', 'Firefox'],
  ['com.microsoft.edgemac', 'Microsoft Edge'],
  ['com.brave.browser', 'Brave'],
  ['company.thebrowser.browser', 'Arc'],
  ['company.thebrowser.dia', 'Dia'],
  ['com.operasoftware.opera', 'Opera'],
  ['com.vivaldi.vivaldi', 'Vivaldi'],
]

function callApp(bundleId: string): string | null {
  const id = bundleId.toLowerCase()
  const match = CALL_APPS.find(([known]) => id === known || id.startsWith(`${known}.`))
  return match ? match[1] : null
}

interface Call {
  pids: Set<number>
  /** Since when it has listened, this time. */
  since: number
  /** Since when it has not listened, though it may yet do so again. */
  micOffSince: number | null
  /** Since when it has neither listened nor played anything. */
  silentSince: number | null
  /** Whether the person was asked about it, or recorded it. */
  settled: boolean
  /** Since when this recording has heard it listening. */
  recordedSince: number | null
  recorded: boolean
}

interface CallWatcherDeps {
  isRecording(): boolean
  /** The processes that belong to Sim. */
  simPids(): ReadonlySet<number>
  /** Whether a process is still there. */
  isRunning(pid: number): boolean
  /** A call is under way that nobody has been asked about. */
  onCall(app: string): void
  /** A call is over, recorded or not. */
  onCallOver(app: string): void
  /** The call being recorded may be over: nobody is listening, though something still plays. */
  onCallQuiet(): void
  /** It was not over. */
  onCallBack(): void
  /** The call being recorded is over. */
  onCallEnded(): void
}

/**
 * Tells calls from the apps that listen and play: when to offer to record one, once for each call,
 * and when the one being recorded is, or may be, over. Muting is not the end of a call, though some
 * apps then let go of the microphone: what they play goes on.
 */
export class CallWatcher {
  private readonly calls = new Map<string, Call>()
  /** Sim's own dictation or browser has the microphone, so whatever else does is no news. */
  private simIsListening = false
  private recording = false
  /** A call heard during this recording has ended. */
  private heardOneEnd = false
  /** The person has been asked whether the call is over. */
  private quiet = false
  private timer: ReturnType<typeof setTimeout> | null = null

  constructor(private readonly deps: CallWatcherDeps) {}

  update(users: readonly AudioUser[]): void {
    const sim = this.deps.simPids()
    this.simIsListening = users.some(({ pid, input }) => input && sim.has(pid))
    const now = performance.now()
    const using = new Map<string, { pids: Set<number>; input: boolean }>()
    for (const { bundleId, pid, input } of users) {
      const app = sim.has(pid) ? null : callApp(bundleId)
      if (!app) continue
      const use = using.get(app) ?? { pids: new Set(), input: false }
      use.pids.add(pid)
      use.input ||= input
      using.set(app, use)
    }
    for (const [app, { pids, input }] of using) {
      const call = this.calls.get(app)
      if (input && (!call || this.isLongQuiet(call, now))) {
        this.calls.set(app, {
          pids,
          since: now,
          micOffSince: null,
          silentSince: null,
          settled: false,
          recordedSince: this.recording ? now : null,
          recorded: call?.recorded ?? false,
        })
      } else if (call) {
        call.pids = pids
        call.silentSince = null
        if (input) this.listens(call, now)
        else this.stopsListening(call, now)
      }
    }
    for (const [app, call] of this.calls) {
      if (using.has(app)) continue
      this.stopsListening(call, now)
      call.silentSince ??= now
    }
    this.look()
  }

  /** The apps in a call now, by name. */
  callApps(): string[] {
    return [...this.calls.keys()]
  }

  /** Call when a recording starts or ends. */
  recordingChanged(): void {
    const recording = this.deps.isRecording()
    if (recording === this.recording) return
    this.recording = recording
    this.heardOneEnd = false
    this.quiet = false
    const now = performance.now()
    for (const call of this.calls.values()) {
      call.recordedSince = recording && call.micOffSince === null ? now : null
      call.recorded = false
      // Stopping early is no reason to be asked about the call just recorded.
      call.settled = true
    }
    this.look()
  }

  /** The person said to keep recording, so the calls so far have no more say in when it ends. */
  keepRecording(): void {
    this.heardOneEnd = false
    this.quiet = false
    const now = performance.now()
    for (const call of this.calls.values()) {
      call.recorded = false
      call.recordedSince = this.recording && call.micOffSince === null ? now : null
    }
  }

  reset(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    this.calls.clear()
    this.simIsListening = false
    this.recording = false
    this.heardOneEnd = false
    this.quiet = false
  }

  private isLongQuiet({ micOffSince }: Call, now: number): boolean {
    return micOffSince !== null && now - micOffSince >= QUIET_AFTER_MS
  }

  private listens(call: Call, now: number): void {
    call.micOffSince = null
    if (this.recording) call.recordedSince ??= now
  }

  private stopsListening(call: Call, now: number): void {
    if (call.micOffSince !== null) return
    call.micOffSince = now
    call.recorded ||= call.recordedSince !== null && now - call.recordedSince >= RECORDED_AFTER_MS
    call.recordedSince = null
  }

  private overAt({ silentSince, pids }: Call): number | null {
    if (silentSince === null) return null
    const hasQuit = ![...pids].some((pid) => this.deps.isRunning(pid))
    return silentSince + (hasQuit ? QUIT_AFTER_MS : OVER_AFTER_MS)
  }

  /** Acts on whatever is due, and looks again when the next thing will be. */
  private look(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    const now = performance.now()

    for (const [app, call] of this.calls) {
      const overAt = this.overAt(call)
      if (overAt === null || now < overAt) continue
      this.calls.delete(app)
      if (call.recorded) this.heardOneEnd = true
      this.deps.onCallOver(app)
    }
    if (this.recording) this.lookForEnd(now)

    let nextMs = Number.POSITIVE_INFINITY
    for (const [app, call] of this.calls) {
      const overAt = this.overAt(call)
      if (overAt !== null) nextMs = Math.min(nextMs, overAt - now)
      if (call.micOffSince !== null) {
        const quietInMs = call.micOffSince + QUIET_AFTER_MS - now
        if (quietInMs > 0) nextMs = Math.min(nextMs, quietInMs)
      } else if (!call.settled && !this.recording && !this.simIsListening) {
        const waitMs = call.since + CALL_AFTER_MS - now
        if (waitMs > 0) nextMs = Math.min(nextMs, waitMs)
        else {
          call.settled = true
          this.deps.onCall(app)
        }
      }
    }
    // What was just acted on may have had it look again already.
    if (this.timer) clearTimeout(this.timer)
    if (Number.isFinite(nextMs)) this.timer = setTimeout(() => this.look(), Math.max(nextMs, 1))
  }

  private lookForEnd(now: number): void {
    const calls = [...this.calls.values()]
    if (this.heardOneEnd && calls.length === 0) {
      this.heardOneEnd = false
      this.quiet = false
      this.deps.onCallEnded()
      return
    }
    const heardOne = this.heardOneEnd || calls.some(({ recorded }) => recorded)
    const quiet = heardOne && calls.length > 0 && calls.every((call) => this.isLongQuiet(call, now))
    const listening = calls.some(({ micOffSince }) => micOffSince === null)
    if (quiet && !this.quiet) {
      this.quiet = true
      this.deps.onCallQuiet()
    } else if (listening && this.quiet) {
      this.quiet = false
      this.deps.onCallBack()
    }
  }
}
