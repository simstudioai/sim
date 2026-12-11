const MINUTE_MS = 60_000

/** A meeting spans at most this long from its first start, pauses and resumes included. */
export const MEETING_MAX_DURATION_MS = 3 * 60 * MINUTE_MS

/** A recording whose desktop has been silent this long is treated as abandoned. */
export const MEETING_STALE_AFTER_MS = 10 * MINUTE_MS

/** How long after it stops a meeting can be resumed. */
export const MEETING_RESUME_WINDOW_MS = 30 * MINUTE_MS

export const MEETING_TITLE_MAX_LENGTH = 300
export const MEETING_SEGMENT_BATCH_MAX = 200
export const MEETING_SEGMENT_TEXT_MAX_LENGTH = 4_000
export const MEETING_TRANSCRIPT_PAGE_SIZE = 500
export const MEETING_LIST_PAGE_SIZE = 50

/** The model new meetings are transcribed with. */
export const MEETING_STT_MODEL = 'scribe_v3_live'
