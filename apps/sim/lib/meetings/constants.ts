import {
  MEET_SPEAKER_NAME_MAX_LENGTH,
  MEET_SPEAKER_TURNS_MAX,
} from '@sim/browser-extension-protocol'
import type { ImportSource, MeetingCallSurface } from '@sim/db/schema'

const MINUTE_MS = 60_000

/** A meeting spans at most this long from its first start, pauses and resumes included. */
export const MEETING_MAX_DURATION_MS = 3 * 60 * MINUTE_MS

/** A recording whose desktop has been silent this long is treated as abandoned. */
export const MEETING_STALE_AFTER_MS = 10 * MINUTE_MS

/**
 * The most recording time one heartbeat accounts for: two of the recorder's 30-second beats, so one
 * lost on the way costs nothing and a Mac that slept is not charged for it.
 */
export const MEETING_HEARTBEAT_MAX_MS = MINUTE_MS

/**
 * The longest one speech session lasts; the recorder opens another at three quarters of it. Each
 * session numbers the voices it hears afresh, so a meeting that needs a second one shows the same
 * people as new speakers: most meetings must fit in one. A token spends money from the moment it
 * is used, so this also bounds what one can spend if its recorder is never heard from again.
 */
export const MEETING_SPEECH_SESSION_MAX_MS = 2 * 60 * MINUTE_MS

/** How much recording time goes unbilled, and usage unchecked, while a recording goes on. */
export const MEETING_BILLING_INTERVAL_MS = 15 * MINUTE_MS

/** How long after it stops a meeting can be resumed. */
export const MEETING_RESUME_WINDOW_MS = 30 * MINUTE_MS

export const MEETING_TITLE_MAX_LENGTH = 300
/** The longest search the meetings list takes, matched against titles and summaries. */
export const MEETING_SEARCH_MAX_LENGTH = 200
/** The most people of one meeting that are taken from a calendar, or shown. */
export const MEETING_ATTENDEES_MAX = 200
/** The most calendar events listed at once, as many as someone will look through. */
export const MEETING_CALENDAR_EVENTS_MAX = 50
/** Characters of a calendar invite that are kept and shown. */
export const MEETING_INVITE_MAX_LENGTH = 20_000
/** The highest a transcript line may be numbered: more lines than any three-hour meeting has. */
export const MEETING_SEQ_MAX = 1_000_000
export const MEETING_SEGMENT_BATCH_MAX = 200
export const MEETING_SPEAKER_BATCH_MAX = 1_000
/** As many voices as the recorder numbers. */
export const MEETING_SPEAKERS_MAX = 999
export const MEETING_SPEAKER_NAME_MAX_LENGTH = MEET_SPEAKER_NAME_MAX_LENGTH
/** Who the meeting app showed speaking, per upload. */
export const MEETING_SPEAKER_TURN_BATCH_MAX = MEET_SPEAKER_TURNS_MAX
/** Who the meeting app showed speaking, per meeting: a change every half second for three hours. */
export const MEETING_SPEAKER_TURNS_MAX = 21_600
export const MEETING_SEGMENT_TEXT_MAX_LENGTH = 4_000
/** Counted for each transcript line on top of its text, so that empty lines have a limit too. */
export const MEETING_LINE_OVERHEAD_BYTES = 32
/**
 * The most transcript one meeting keeps, in bytes. Three hours of fast talk come to under
 * half of it, in any script.
 */
export const MEETING_TRANSCRIPT_MAX_BYTES = 1_000_000
/**
 * The most transcript one read of a whole meeting returns, in bytes, newest lines first. It bounds
 * what a model is sent, and with the other parts of a meeting keeps a reply to the worker far
 * below the size the worker refuses.
 */
export const MEETING_TRANSCRIPT_READ_MAX_BYTES = 500_000
export const MEETING_TRANSCRIPT_PAGE_SIZE = 500
/** Transcript lines one search passage covers. Stored passages depend on it, so it is fixed. */
export const MEETING_PASSAGE_LINES = 12
export const MEETING_LIST_PAGE_SIZE = 50

/**
 * The most Markdown a summary or notes hold, in bytes. PostgreSQL refuses to index a text whose
 * distinct words pass 1 MB, counted with what it adds to each: up to three times the text's own
 * size, when it is all hyphenated words.
 */
export const MEETING_DOC_MAX_BYTES = 300_000
/**
 * The most the editor lets someone write, so that they meet this limit, which tells them, before the
 * one in bytes. It is also as much as a model is shown.
 */
export const MEETING_DOC_MAX_CHARACTERS = 100_000
/** The first paragraph of a summary stands alone in lists, so one longer than this stays in the body. */
export const MEETING_GIST_MAX_LENGTH = 1_000

/** How long a deleted meeting can be restored, unless the organization chooses. */
export const DELETED_MEETING_RETENTION_HOURS = 30 * 24
/** How long what someone recorded outlives their leaving the organization, whatever it chooses. */
export const DEPARTED_MEETING_RETENTION_HOURS = 30 * 24

/** The most people one request can share a meeting with. */
export const MEETING_SHARE_BATCH_MAX = 50

/** What people call each product meetings are imported from. */
export const MEETING_IMPORT_SOURCE_NAMES: Record<ImportSource, string> = {
  glean: 'Glean',
}

/** What people call each app whose call chat the recorder can post its notice in. */
export const MEETING_CALL_SURFACE_NAMES: Record<MeetingCallSurface, string> = {
  zoom: 'Zoom',
  meet: 'Google Meet',
  teams: 'Microsoft Teams',
}

/** The most audio one track of one capture may upload: about 3 hours at the recorder's bitrate, doubled. */
export const MEETING_AUDIO_MAX_BYTES = 64 * 1024 * 1024
/** The most stretches one track's audio may be cut into: each pause, switch of device or sleep is one. */
export const MEETING_AUDIO_TIMELINE_MAX = 10_000

/** Less speech than this is not worth summarizing. */
export const MEETING_MIN_SPEECH_MS = MINUTE_MS
