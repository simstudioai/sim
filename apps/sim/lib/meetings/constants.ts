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
 * The longest one speech session lasts; the recorder then opens another. A token spends money from
 * the moment it is used, so this bounds what one can spend before usage is checked again.
 */
export const MEETING_SPEECH_SESSION_MAX_MS = 15 * MINUTE_MS

/** How long after it stops a meeting can be resumed. */
export const MEETING_RESUME_WINDOW_MS = 30 * MINUTE_MS

export const MEETING_TITLE_MAX_LENGTH = 300
export const MEETING_SEGMENT_BATCH_MAX = 200
export const MEETING_SPEAKER_BATCH_MAX = 1_000
export const MEETING_SEGMENT_TEXT_MAX_LENGTH = 4_000
export const MEETING_TRANSCRIPT_PAGE_SIZE = 500
export const MEETING_LIST_PAGE_SIZE = 50

/** How long a deleted meeting can be restored, unless the organization chooses. */
export const DELETED_MEETING_RETENTION_HOURS = 30 * 24
/** How long what someone recorded outlives their leaving the organization, whatever it chooses. */
export const DEPARTED_MEETING_RETENTION_HOURS = 30 * 24

/** The most people one request can share a meeting with. */
export const MEETING_SHARE_BATCH_MAX = 50

/** The model new meetings are transcribed with. */
export const MEETING_STT_MODEL = 'scribe_v3_live'
