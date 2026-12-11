/** What the main process and the hidden recorder page say to each other. */
import type { DesktopMeetingTrack, DesktopMeetingTrackStatus } from '@sim/desktop-bridge'

export const MEETING_SAMPLE_RATE = 16_000
export const MEETING_TRACKS = ['me', 'others'] as const satisfies readonly DesktopMeetingTrack[]

export type CaptureCommand =
  /** Opens both tracks; `elapsedMs` is the meeting time now. */
  | { type: 'start'; elapsedMs: number }
  /** Corrects the page's meeting time, after the Mac slept. */
  | { type: 'sync'; elapsedMs: number }
  /** Closes both tracks, sends what was still being said, and answers `halted`. */
  | { type: 'halt' }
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
  | { type: 'speaker'; ref: string; speakerLabel: string }
  /** A track's sound stopped by itself, and it should be opened again. */
  | { type: 'lost'; track: DesktopMeetingTrack }
  | { type: 'halted' }

/** A speech-to-text session to connect to, or null when there is none to be had now. */
export interface SpeechSession {
  protocol: 'elevenlabs-realtime'
  url: string
  /** Sim ends the session itself after this long. */
  maxDurationMs: number
}

/** The recorder page's only way out, injected by its preload. */
export interface CapturePageApi {
  openSpeechSession(track: DesktopMeetingTrack): Promise<SpeechSession | null>
  send(event: CaptureEvent): void
}
