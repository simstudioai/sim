/** What the main process and the hidden recorder page say to each other. */
import type { DesktopMeetingTrack, DesktopMeetingTrackStatus } from '@sim/desktop-bridge'

export const MEETING_SAMPLE_RATE = 16_000
export const MEETING_TRACKS = ['me', 'others'] as const satisfies readonly DesktopMeetingTrack[]

/** How long a paused meeting keeps its speech-to-text sessions, which close after 15 s without sound. */
export const PAUSE_LINGER_MS = 10_000

export type CaptureCommand =
  /** Opens both tracks; `elapsedMs` is the meeting time now. */
  | { type: 'start'; elapsedMs: number }
  /** Closes both tracks, sends what was still being said, and answers `halted` by the same id. */
  | { type: 'halt'; id: number; pausing: boolean }
  /** Settles what is being said right now, and finishes once it has. */
  | { type: 'flush' }
  /** Opens a failed track again. */
  | { type: 'retry'; track: DesktopMeetingTrack }

/** A line as it was heard, at its place in the meeting. */
export interface HeardLine {
  track: DesktopMeetingTrack
  kind: 'speech' | 'gap'
  text: string
  startMs: number
  endMs: number
  /** Names the line to a later `speaker` event. */
  ref?: string
}

export type CaptureEvent =
  | { type: 'track'; track: DesktopMeetingTrack; status: DesktopMeetingTrackStatus }
  | { type: 'line'; line: HeardLine }
  | { type: 'partial'; track: DesktopMeetingTrack; text: string }
  /** Who spoke a line, as its session names them; another session's names are other people's. */
  | { type: 'speaker'; ref: string; session: string; speaker: string }
  /** Two names a session gave were one person's, whom it calls `to` from now on. */
  | { type: 'speakers-merged'; session: string; from: string; to: string }
  /** A track's sound stopped by itself, and it should be opened again in a moment. */
  | { type: 'lost'; track: DesktopMeetingTrack; retryInMs: number }
  | { type: 'halted'; id: number }

/** Why there is no speech-to-text session to be had now, and how long Sim asked to be left alone. */
export interface NoSpeechSession {
  retryAfterMs: number | null
}

/** A speech-to-text session to connect to. */
export interface SpeechSession {
  protocol: 'elevenlabs-realtime'
  url: string
  /** Sim ends the session itself after this long. */
  maxDurationMs: number
}

/** The recorder page's only way out, injected by its preload. */
export interface CapturePageApi {
  openSpeechSession(track: DesktopMeetingTrack): Promise<SpeechSession | NoSpeechSession>
  send(event: CaptureEvent): void
}
