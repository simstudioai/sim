/** What the main process and the recording pill say to each other. */
import type { DesktopMeetingRecording } from '@sim/desktop-bridge'

export type PillCommand =
  | 'pause'
  | 'resume'
  | 'stop'
  | 'open'
  | 'dismiss'
  | 'keep-recording'
  | 'retry-me'
  | 'retry-others'
  | 'sign-in'
  | 'microphone-settings'
  | 'call-audio-settings'
  | 'record'
  | 'not-now'
  | 'mute-app'

export interface PillMessage {
  text: string
  actions: { command: PillCommand; label: string }[]
}

export type PillView =
  | {
      kind: 'recording'
      phase: DesktopMeetingRecording['phase']
      /** Time since the meeting started, when this was sent. */
      elapsedMs: number
      /** Whether a stopped meeting can still be resumed. */
      canResume: boolean
      message: PillMessage | null
      /** An answer came while the meeting's window was hidden. */
      hasAnswer: boolean
    }
  /** An offer to record a call or a meeting, which stays until it is answered. */
  | { kind: 'offer'; message: PillMessage }

export interface PillApi {
  getView(): Promise<PillView | null>
  onView(callback: (view: PillView) => void): () => void
  send(command: PillCommand): void
  /** The size the pill takes up. */
  resize(width: number, height: number): void
}
