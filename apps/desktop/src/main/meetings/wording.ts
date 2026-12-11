import type {
  DesktopMeetingNotice,
  DesktopMeetingRecording,
  DesktopMeetingRefusal,
} from '@sim/desktop-bridge'
import type { PillView } from '@/shared/meeting-pill'

/** Awaiting approval by Sim's and customers' lawyers; change it here only. */
export const CONSENT = {
  title: 'Record this meeting?',
  reminder:
    'This meeting will be transcribed. Let everyone in the meeting know before you continue.',
  organization: (name: string) => `It will be kept in ${name}.`,
  notice:
    "Heads up: I'm using Sim to transcribe this meeting for my notes. No audio is saved. Let me know if you'd rather I didn't.",
} as const

/** Why a recording could not start, where that is worth saying. */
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
  sleep_paused: 'Recording paused because this Mac went to sleep.',
  sleep_stopped: 'This Mac was asleep. Recording stopped.',
  transcription_unavailable: 'Transcription is unavailable right now. Recording paused.',
}

const RECONNECTING = 'Reconnecting to Sim… your transcript is being saved on this Mac.'
const OFFLINE = "You're offline. Transcription is paused and will pick up when you reconnect."

/** The one thing most worth telling, if there is any. */
function message(recording: DesktopMeetingRecording): PillView['message'] {
  const { phase, notice, prompt, connection, tracks } = recording
  if (notice === 'signed_out') {
    return { text: NOTICES.signed_out, action: { command: 'sign-in', label: 'Sign in' } }
  }
  if (notice) return { text: NOTICES[notice] }
  if (prompt === 'still_recording') {
    return {
      text: 'Still recording?',
      action: { command: 'keep-recording', label: 'Keep recording' },
    }
  }
  if (phase === 'saving') return { text: 'Saving transcript' }
  if (phase === 'recording') {
    if (tracks.others === 'failed') {
      return {
        text: 'Only your microphone is being transcribed',
        action: { command: 'retry-others', label: 'Retry' },
      }
    }
    if (tracks.me === 'failed') {
      return {
        text: 'Only the call is being transcribed',
        action: { command: 'retry-me', label: 'Retry' },
      }
    }
  }
  if (connection === 'reconnecting' && (phase === 'recording' || phase === 'paused')) {
    const heard = Object.values(tracks).includes('live')
    return { text: heard || phase === 'paused' ? RECONNECTING : OFFLINE }
  }
  if (prompt === 'stopping_soon') return { text: 'Recording stops in 10 minutes' }
  return null
}

/** The pill for a meeting. */
export function pillView(recording: DesktopMeetingRecording, hasAnswer: boolean): PillView {
  return {
    phase: recording.phase,
    elapsedMs: recording.elapsedMs,
    canResume: recording.resumableUntil !== null,
    message: message(recording),
    hasAnswer,
  }
}
