import type {
  DesktopMeetingNotice,
  DesktopMeetingRecording,
  DesktopMeetingRefusal,
  DesktopMeetingTrack,
} from './index'

/** Why a recording could not start or resume, where that is worth saying. */
export const MEETING_REFUSALS: Partial<Record<DesktopMeetingRefusal, string>> = {
  recording_elsewhere: "You're recording on another Mac.",
  not_resumable: 'This meeting can no longer be resumed.',
  signed_out: "You're signed out of Sim.",
  out_of_usage: 'Your organization is out of Sim usage.',
  access_removed: 'Meeting notes are turned off for you.',
  rate_limited: 'Too many recordings started. Try again in a minute.',
  offline: "Can't reach Sim. Check your connection and try again.",
  failed: "Couldn't start recording. Try again.",
}

const NOTICES: Record<DesktopMeetingNotice, string> = {
  signed_out: "You're signed out of Sim. Recording stopped.",
  out_of_usage: 'Your organization is out of Sim usage. Recording stopped.',
  access_removed: 'Meeting notes are turned off for you.',
  stopped_elsewhere: 'This meeting was stopped on another Mac.',
  deleted: 'This meeting was deleted or is no longer yours.',
  ended: 'Recording stopped.',
  capture_failed: "Sim can't hear this meeting. Recording stopped.",
  time_limit: 'A meeting can be up to 3 hours long. Recording stopped.',
  call_ended: 'The call ended. Recording stopped.',
  sleep_paused: 'Recording paused because this Mac went to sleep.',
  sleep_stopped: 'This Mac was asleep. Recording stopped.',
  transcription_unavailable: 'Transcription is unavailable right now. Recording paused.',
}

/** What the person can do about what a recording has to say. */
export type MeetingRemedy =
  { type: 'keep-recording' } | { type: 'sign-in' } | { type: 'retry'; track: DesktopMeetingTrack }

export interface MeetingMessage {
  text: string
  remedy?: MeetingRemedy
  /** The macOS privacy settings where Sim is allowed to hear what it cannot. */
  settings?: 'microphone' | 'call-audio'
}

/** Whether a recording is under way, paused or not. */
export function isLivePhase(
  phase: DesktopMeetingRecording['phase']
): phase is 'recording' | 'paused' {
  return phase === 'recording' || phase === 'paused'
}

function describeNotice(notice: DesktopMeetingNotice): MeetingMessage | null {
  // The page may be older than the app, and not know what its notice means.
  const text: string | undefined = NOTICES[notice]
  if (!text) return null
  return notice === 'signed_out' ? { text, remedy: { type: 'sign-in' } } : { text }
}

/** The one thing most worth telling about a recording, if there is any. */
export function describeRecording(recording: DesktopMeetingRecording): MeetingMessage | null {
  const { phase, notice, prompt, connection } = recording
  if (notice) return describeNotice(notice)
  if (recording.cannotSave && recording.unsentLines > 0) {
    return { text: "Sim can't save the transcript on this Mac. Free up disk space to keep it." }
  }
  if (prompt === 'still_recording') {
    return { text: 'Still recording?', remedy: { type: 'keep-recording' } }
  }
  const { me, others } = recording.tracks
  if (phase === 'recording') {
    // Ahead of a failed track: with one failed and the other untranscribed, nothing is.
    const untranscribed =
      me === 'untranscribed' ? 'me' : others === 'untranscribed' ? 'others' : null
    if (untranscribed) {
      return {
        text: "Sim can't transcribe this right now",
        remedy: { type: 'retry', track: untranscribed },
      }
    }
    if (others === 'failed') {
      return {
        text: 'Only your microphone is being transcribed',
        remedy: { type: 'retry', track: 'others' },
        settings: 'call-audio',
      }
    }
    if (me === 'failed') {
      return {
        text: 'Only the call is being transcribed',
        remedy: { type: 'retry', track: 'me' },
        settings: 'microphone',
      }
    }
    if (me === 'silent') {
      // Only a call that is heard tells the microphone apart as what hears nothing.
      if (others === 'live') {
        return {
          text: "Sim can't hear your microphone. Check it isn't muted.",
          settings: 'microphone',
        }
      }
      // A call that is quiet too is a quiet meeting, which no microphone setting changes.
      const text = "Sim hasn't heard anything for a while"
      return others === 'silent' ? { text } : { text, settings: 'microphone' }
    }
  }
  if (connection === 'reconnecting' && isLivePhase(phase)) {
    const unheard =
      phase === 'recording' &&
      me !== 'live' &&
      others !== 'live' &&
      (me === 'reconnecting' || others === 'reconnecting')
    return {
      text: unheard
        ? "Can't reach Sim. Transcription is paused and will pick up when you reconnect."
        : 'Reconnecting to Sim… your transcript is being saved on this Mac.',
    }
  }
  if (phase === 'recording' && (me === 'reconnecting' || others === 'reconnecting')) {
    return { text: 'Transcription is reconnecting and will pick up on its own.' }
  }
  if (prompt === 'stopping_soon') return { text: 'Recording stops in 10 minutes' }
  return null
}
