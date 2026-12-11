import {
  type DesktopMeetingRecording,
  describeRecording,
  MEETING_REFUSALS,
  type MeetingMessage,
  type MeetingRemedy,
} from '@sim/desktop-bridge'

/** Why a recording could not start or resume, where that is worth saying. */
export const REFUSALS = MEETING_REFUSALS

/** Why a page without a recorder cannot record. */
export const NO_RECORDER = {
  browser: 'Meetings are recorded in Sim Desktop for Mac.',
  not_a_mac: 'Meetings can only be recorded on a Mac.',
  old_macos: 'Meeting notes need macOS 14.2 or later.',
  old_app: 'Update Sim Desktop to record meetings.',
} as const

/** What the person can do here about what a recording has to say. */
export type RecordingRemedy = Exclude<MeetingRemedy, { type: 'sign-in' }>

interface RecordingMessage extends MeetingMessage {
  remedy?: RecordingRemedy
}

/** The one thing most worth telling about a recording, if there is any. */
export function recordingMessage(recording: DesktopMeetingRecording): RecordingMessage | null {
  const message = describeRecording(recording)
  if (!message) return null
  const { text, remedy } = message
  // Signing in is the app's own to offer: this page is only there for someone signed in.
  return remedy && remedy.type !== 'sign-in' ? { text, remedy } : { text }
}
