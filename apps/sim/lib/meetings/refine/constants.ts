const MINUTE_MS = 60_000

/** How long after Stop the recorder has to upload a capture's audio before it is gone without. */
export const REFINE_AUDIO_WAIT_MS = 5 * MINUTE_MS
/**
 * How long a summary held back for a second transcription waits at most. Past it, the summary is
 * written from the live transcript, as though there had been no audio.
 */
export const REFINE_BACKSTOP_MS = 15 * MINUTE_MS
/** The longest one track's transcription is waited for: within what an outbox handler may run. */
export const REFINE_BATCH_CALL_TIMEOUT_MS = 7 * MINUTE_MS
/** Leaves time, before the backstop, to replace the lines and start the summary. */
export const REFINE_APPLY_MARGIN_MS = MINUTE_MS
/** How long an upload URL, or the URL ElevenLabs reads the audio from, stays valid. */
export const REFINE_URL_TTL_MS = 15 * MINUTE_MS
/** Audio still in storage this long after Stop is deleted, whatever became of it. */
export const MEETING_AUDIO_MAX_AGE_MS = 6 * 60 * MINUTE_MS
/** Rows of audio long deleted are forgotten after this. */
export const MEETING_AUDIO_ROW_RETENTION_MS = 30 * 24 * 60 * MINUTE_MS
/** How the recorder's audio is stored and sent. */
export const MEETING_AUDIO_CONTENT_TYPE = 'audio/ogg'
