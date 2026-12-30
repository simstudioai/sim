import type { DesktopMeetingTrack, DesktopMeetingTrackStatus } from '@sim/desktop-bridge'
import { SILENCE_PEAK } from '@sim/speech-protocol'
import { type CaptureEvent, MEETING_TRACKS } from '@/shared/meeting-capture'

/** A microphone giving nothing but zeros for this long is one Sim cannot hear. */
const ZEROS_MS = 30_000
/** Neither track hearing anything to transcribe for this long is worth telling. */
const QUIET_MS = 2 * 60_000

interface Hearing {
  /** What the track last said of itself; null until it has. */
  status: DesktopMeetingTrackStatus | null
  /** The meeting time since which it has heard nothing loud enough to transcribe. */
  quietSinceMs: number
  /** The meeting time since which it has heard nothing but zeros, while live; null until it hears. */
  zerosSinceMs: number | null
  silent: boolean
}

/**
 * Tells when Sim hears nothing: a microphone giving only zeros, or a meeting where neither track has
 * heard anything to transcribe for a while. The call's sound alone is no sign: a call nobody speaks
 * in is all zeros too. A track that says it is `live` is passed on as `silent` instead, until sound
 * comes; nothing else about the recording changes.
 */
export class SilenceWatch {
  private hearing = new Map<DesktopMeetingTrack, Hearing>()

  constructor(private readonly send: (event: CaptureEvent) => void) {}

  /** Starts over, for a meeting heard from `elapsedMs` on. */
  reset(elapsedMs: number): void {
    this.hearing = new Map(
      MEETING_TRACKS.map((track) => [
        track,
        { status: null, quietSinceMs: elapsedMs, zerosSinceMs: null, silent: false },
      ])
    )
  }

  /** Passes on what the recorder page says, with each track's status as the person should see it. */
  report(event: CaptureEvent): void {
    const hearing = event.type === 'track' ? this.hearing.get(event.track) : undefined
    if (hearing && event.type === 'track') {
      const was = hearing.status
      hearing.status = event.status
      // Zeros count from the first sound it hears live: before that it heard nothing of its own.
      if (event.status !== 'live' || was !== 'live') hearing.zerosSinceMs = null
      if (event.status !== 'live') hearing.silent = false
      if (event.status === 'live' && hearing.silent) {
        this.send({ ...event, status: 'silent' })
        return
      }
    }
    this.send(event)
  }

  /** Takes the loudest sample of the next sound a track heard, which ended at `endMs`. */
  hear(track: DesktopMeetingTrack, loudest: number, endMs: number): void {
    const heard = this.hearing.get(track)
    if (!heard) return
    if (loudest >= SILENCE_PEAK) heard.quietSinceMs = endMs
    if (loudest > 0) heard.zerosSinceMs = endMs
    else heard.zerosSinceMs ??= endMs
    let quiet = true
    for (const { quietSinceMs } of this.hearing.values()) {
      if (endMs - quietSinceMs < QUIET_MS) quiet = false
    }
    for (const [name, hearing] of this.hearing) {
      const { zerosSinceMs } = hearing
      const zeros = name === 'me' && hearing.status === 'live' && zerosSinceMs !== null
      const silent = quiet || (zeros && endMs - zerosSinceMs >= ZEROS_MS)
      if (silent === hearing.silent) continue
      hearing.silent = silent
      if (hearing.status !== 'live') continue
      this.send({ type: 'track', track: name, status: silent ? 'silent' : 'live' })
    }
  }
}
