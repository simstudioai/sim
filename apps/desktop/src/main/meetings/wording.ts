import {
  describeRecording,
  type DesktopMeetingRecording,
  type MeetingRemedy,
} from '@sim/desktop-bridge'
import type { PillCommand, PillView } from '@/shared/meeting-pill'

/** What people are told before a recording; change it here only. */
export const CONSENT = {
  title: 'Record this meeting?',
  reminder:
    'This meeting will be transcribed. Let everyone in the meeting know before you continue.',
  organization: (name: string) => `It will be kept in ${name}.`,
  /** `keepsAudio`: its audio is kept until it has been transcribed again, so it is not said. */
  notice: (keepsAudio: boolean) =>
    keepsAudio
      ? "Heads up: I'm using Sim to transcribe this meeting for my notes. Let me know if you'd rather I didn't."
      : "Heads up: I'm using Sim to transcribe this meeting for my notes. No audio is saved. Let me know if you'd rather I didn't.",
} as const

/** What people are asked, at their first recording of a call, about naming its speakers. */
export const SPEAKER_NAMES = {
  title: 'Name the speakers?',
  message:
    'Sim can read who is talking in Zoom, and who the other person is in a Google Meet or Teams call of two, and use their names in the transcript.',
  /** Added while macOS has yet to let Sim read other apps. */
  macOSAsks: 'macOS will ask you to allow this.',
  allow: 'Allow',
  notNow: 'Not now',
} as const

function remedyAction(remedy: MeetingRemedy): { command: PillCommand; label: string } {
  switch (remedy.type) {
    case 'sign-in':
      return { command: 'sign-in', label: 'Sign in' }
    case 'keep-recording':
      return { command: 'keep-recording', label: 'Keep recording' }
    case 'retry':
      return { command: remedy.track === 'me' ? 'retry-me' : 'retry-others', label: 'Retry' }
  }
}

function message(recording: DesktopMeetingRecording): PillView['message'] {
  const told = describeRecording(recording)
  if (told) {
    const { text, remedy, settings } = told
    return {
      text,
      actions: [
        ...(settings ? [{ command: `${settings}-settings` as const, label: 'Settings' }] : []),
        ...(remedy ? [remedyAction(remedy)] : []),
      ],
    }
  }
  return recording.phase === 'saving' ? { text: 'Saving transcript', actions: [] } : null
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
