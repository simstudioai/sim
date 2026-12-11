import type {
  DesktopMeetingNotice,
  DesktopMeetingRecording,
  DesktopMeetingRefusal,
  DesktopMeetingTrack,
} from '@sim/desktop-bridge'

/** Why a recording could not start or resume, where that is worth saying. */
export const REFUSALS: Partial<Record<DesktopMeetingRefusal, string>> = {
  recording_elsewhere: "You're recording on another Mac.",
  not_resumable: 'This meeting can no longer be resumed.',
  signed_out: "You're signed out of Sim.",
  out_of_usage: 'Your organization is out of Sim usage.',
  access_removed: 'Meeting notes are turned off for you.',
  rate_limited: 'Too many recordings started. Try again in a minute.',
  offline: "Can't reach Sim. Check your connection and try again.",
  failed: "Couldn't start recording. Try again.",
}

/** Why a page without a recorder cannot record. */
export const NO_RECORDER = {
  browser: 'Meetings are recorded in Sim Desktop for Mac.',
  not_a_mac: 'Meetings can only be recorded on a Mac.',
  old_macos: 'Meeting notes need macOS 14.2 or later.',
  old_app: 'Update Sim Desktop to record meetings.',
} as const

const NOTICES: Record<DesktopMeetingNotice, string> = {
  signed_out: "You're signed out of Sim. Recording stopped.",
  out_of_usage: 'Your organization is out of Sim usage. Recording stopped.',
  access_removed: 'Meeting notes are turned off for you.',
  stopped_elsewhere: 'This meeting was stopped on another Mac.',
  deleted: 'This meeting was deleted or is no longer yours.',
  ended: 'Recording stopped.',
  capture_failed: "Sim can't hear this meeting. Recording stopped.",
  time_limit: 'A meeting can be up to 3 hours long. Recording stopped.',
  calendar_event_ended: 'The meeting ended. Recording stopped.',
  call_ended: 'The call ended. Recording stopped.',
  transcription_unavailable: 'Transcription is unavailable right now. Recording paused.',
}

/** What the person can do about what a recording has to say. */
export type RecordingRemedy =
  | { type: 'keep-recording' }
  | { type: 'retry'; track: DesktopMeetingTrack }

interface RecordingMessage {
  text: string
  remedy?: RecordingRemedy
}

/** The one thing most worth telling about a recording, if there is any. */
export function recordingMessage(recording: DesktopMeetingRecording): RecordingMessage | null {
  const { phase, notice, prompt, connection, tracks } = recording
  if (notice) return { text: NOTICES[notice] }
  if (prompt === 'still_recording')
    return { text: 'Still recording?', remedy: { type: 'keep-recording' } }
  if (phase === 'recording') {
    if (tracks.others === 'failed')
      return {
        text: 'Only your microphone is being transcribed',
        remedy: { type: 'retry', track: 'others' },
      }
    if (tracks.me === 'failed')
      return {
        text: 'Only the call is being transcribed',
        remedy: { type: 'retry', track: 'me' },
      }
  }
  if (connection === 'reconnecting' && (phase === 'recording' || phase === 'paused')) {
    const heard = phase === 'paused' || Object.values(tracks).includes('live')
    return {
      text: heard
        ? 'Reconnecting to Sim… your transcript is being saved on this Mac.'
        : "You're offline. Transcription is paused and will pick up when you reconnect.",
    }
  }
  if (prompt === 'stopping_soon') return { text: 'Recording stops in 10 minutes' }
  return null
}
