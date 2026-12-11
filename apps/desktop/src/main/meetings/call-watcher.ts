import type { MicrophoneUser } from '@/main/meetings/microphone-use'

/** A browser or app uses the microphone this long before it counts as a call. */
const CALL_AFTER_MS = 5_000
/** A call is over once its app has let go of the microphone for this long. */
const OVER_AFTER_MS = 60_000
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
  since: number
  /** Since when the app has let go of the microphone, while it may yet take it back. */
  releasedAt: number | null
  /** Whether the person was asked about it, or recorded it. */
  settled: boolean
  /** Since when this recording has heard it. */
  recordedSince: number | null
  recorded: boolean
}

interface CallWatcherDeps {
  isRecording(): boolean
  /** Whether a process belongs to Sim. */
  isSim(pid: number): boolean
  /** A call is under way that nobody has been asked about. */
  onCall(app: string): void
  /** The call being recorded is over. */
  onCallEnded(): void
}

/**
 * Tells calls from the microphone coming and going: when to offer to record one, once for each
 * call, and when the one being recorded is over.
 */
export class CallWatcher {
  private readonly calls = new Map<string, Call>()
  /** Sim's own dictation or browser has the microphone, so whatever else does is no news. */
  private simIsListening = false
  private recording = false
  /** A call heard during this recording has ended. */
  private heardOneEnd = false
  private timer: ReturnType<typeof setTimeout> | null = null

  constructor(private readonly deps: CallWatcherDeps) {}

  update(users: readonly MicrophoneUser[]): void {
    this.simIsListening = users.some(({ pid }) => this.deps.isSim(pid))
    const active = new Set<string>()
    for (const { bundleId, pid } of users) {
      const app = this.deps.isSim(pid) ? null : callApp(bundleId)
      if (app) active.add(app)
    }
    const now = performance.now()
    for (const app of active) {
      const call = this.calls.get(app)
      if (call) call.releasedAt = null
      else {
        this.calls.set(app, {
          since: now,
          releasedAt: null,
          settled: false,
          recordedSince: this.recording ? now : null,
          recorded: false,
        })
      }
    }
    for (const [app, call] of this.calls) {
      if (active.has(app) || call.releasedAt !== null) continue
      call.releasedAt = now
      call.recorded ||= call.recordedSince !== null && now - call.recordedSince >= RECORDED_AFTER_MS
    }
    this.look()
  }

  /** Call when a recording starts or ends. */
  recordingChanged(): void {
    const recording = this.deps.isRecording()
    if (recording === this.recording) return
    this.recording = recording
    this.heardOneEnd = false
    const now = performance.now()
    for (const call of this.calls.values()) {
      call.recordedSince = recording && call.releasedAt === null ? now : null
      call.recorded = false
      // Stopping early is no reason to be asked about the call just recorded.
      call.settled = true
    }
    this.look()
  }

  reset(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    this.calls.clear()
    this.simIsListening = false
    this.recording = false
    this.heardOneEnd = false
  }

  /** Acts on whatever is due, and looks again when the next thing will be. */
  private look(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    const now = performance.now()

    for (const [app, call] of this.calls) {
      if (call.releasedAt === null || now - call.releasedAt < OVER_AFTER_MS) continue
      this.calls.delete(app)
      if (call.recorded) this.heardOneEnd = true
    }
    if (this.recording && this.heardOneEnd && this.calls.size === 0) {
      this.heardOneEnd = false
      this.deps.onCallEnded()
    }

    let nextMs = Number.POSITIVE_INFINITY
    for (const [app, call] of this.calls) {
      if (call.releasedAt !== null) {
        nextMs = Math.min(nextMs, call.releasedAt + OVER_AFTER_MS - now)
      } else if (!call.settled && !this.recording && !this.simIsListening) {
        const waitMs = call.since + CALL_AFTER_MS - now
        if (waitMs > 0) nextMs = Math.min(nextMs, waitMs)
        else {
          call.settled = true
          this.deps.onCall(app)
        }
      }
    }
    if (Number.isFinite(nextMs)) this.timer = setTimeout(() => this.look(), Math.max(nextMs, 1))
  }
}
