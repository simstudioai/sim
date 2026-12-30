/** What the main process and the hidden recorder page say to each other. */
import type { DesktopMeetingTrack, DesktopMeetingTrackStatus } from '@sim/desktop-bridge'
import {
  type SpeakerStats,
  SPEECH_INPUT_SAMPLE_RATE,
  type SpeechSession,
} from '@sim/speech-protocol'

/** What the recorder hears at, which is what every speech-to-text connection is handed. */
export const MEETING_SAMPLE_RATE = SPEECH_INPUT_SAMPLE_RATE
export const MEETING_TRACKS = ['me', 'others'] as const satisfies readonly DesktopMeetingTrack[]

/** How long a paused meeting keeps its speech-to-text sessions, which close after 15 s without sound. */
export const PAUSE_LINGER_MS = 10_000

/** A microphone this Mac has, as the person chooses it by name. */
export interface Microphone {
  deviceId: string
  label: string
}

export type CaptureCommand =
  /**
   * Opens both tracks; `elapsedMs` is the meeting time now. `microphone` is the device chosen to
   * be heard through, or null for whichever this Mac uses. `keepAudio` also encodes what is heard,
   * for Sim to transcribe again once the meeting stops.
   */
  | { type: 'start'; elapsedMs: number; microphone: string | null; keepAudio: boolean }
  /** Hears the person through another microphone from now on, as `start` names it. */
  | { type: 'microphone'; microphone: string | null }
  /** Closes both tracks, sends what was still being said, and answers `halted` by the same id. */
  | { type: 'halt'; id: number; pausing: boolean }
  /** Settles what is being said right now, and finishes once it has. */
  | { type: 'flush' }
  /** Opens a failed track again. */
  | { type: 'retry'; track: DesktopMeetingTrack }
  /** The words speech-to-text should listen for from now on, as Sim gave them last. */
  | { type: 'keyterms'; keyterms: string[] }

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
  | {
      type: 'track'
      track: DesktopMeetingTrack
      status: DesktopMeetingTrackStatus
      /** A `failed` track whose sound still comes, though none of it could be transcribed. */
      stillHeard?: true
    }
  | { type: 'line'; line: HeardLine }
  | { type: 'partial'; track: DesktopMeetingTrack; text: string }
  /** Who spoke a line, as its session names them; another session's names are other people's. */
  | { type: 'speaker'; ref: string; session: string; speaker: string }
  /** Two names a session gave were one person's, whom it calls `to` from now on. */
  | { type: 'speakers-merged'; session: string; from: string; to: string }
  /** What the people a session told apart are called, by its names for them, all it knows so far. */
  | { type: 'speaker-names'; session: string; names: Record<string, string> }
  /** How well a session that told speakers apart did, once it is over. */
  | ({ type: 'speaker-stats'; session: string } & SpeakerStats)
  /** A speech-to-text session Sim gave never became ready: it `timed-out`, or was `closed` first. */
  | { type: 'session-failed'; track: DesktopMeetingTrack; reason: 'timed-out' | 'closed' }
  /** What a track transcribed, once it is over: the lines it made, of how many sessions, how loud. */
  | {
      type: 'speech-summary'
      track: DesktopMeetingTrack
      lines: number
      sessions: number
      loudestSample: number
    }
  /** Speech-to-text kept the key terms it had. */
  | { type: 'keyterms-rejected'; track: DesktopMeetingTrack; reason: string }
  /** A track's sound stopped by itself, and it should be opened again in a moment. */
  | { type: 'lost'; track: DesktopMeetingTrack; retryInMs: number }
  | { type: 'halted'; id: number }
  /** The microphones this Mac has now, besides its default; none while their names are withheld. */
  | { type: 'microphones'; microphones: Microphone[] }
  /**
   * A packet of a track's encoded audio. `segment` names one run of the page's encoder; `head` is
   * the encoder's `decoderConfig.description`, with its first packet.
   */
  | {
      type: 'audio'
      track: DesktopMeetingTrack
      segment: string
      data: Uint8Array
      durationUs: number
      head?: Uint8Array
    }
  /** Sound from `segmentMs` into a run of the encoder was heard at `meetingMs`. */
  | {
      type: 'audio-span'
      track: DesktopMeetingTrack
      segment: string
      segmentMs: number
      meetingMs: number
    }
  /** A track's audio could not be encoded; what it had is not worth sending. */
  | { type: 'audio-failed'; track: DesktopMeetingTrack; reason: string }

/** Opus at 24 kbit/s keeps speech as speech-to-text needs it, at about 11 MB an hour. */
export const MEETING_AUDIO_BITRATE = 24_000

/** Why there is no speech-to-text session to be had now, and how long Sim asked to be left alone. */
export interface NoSpeechSession {
  retryAfterMs: number | null
}

/** The recorder page's only way out, injected by its preload. */
export interface CapturePageApi {
  openSpeechSession(track: DesktopMeetingTrack): Promise<SpeechSession | NoSpeechSession>
  send(event: CaptureEvent): void
}
