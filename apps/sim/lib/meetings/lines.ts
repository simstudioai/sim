import { meetingSegment, meetingSpeaker } from '@sim/db/schema'
import { and, eq, sql } from 'drizzle-orm'

/** Joins a line to its voice's name, for {@link lineColumns}: `.leftJoin(meetingSpeaker, namesLine)`. */
export const namesLine = and(
  eq(meetingSpeaker.meetingId, meetingSegment.meetingId),
  eq(meetingSpeaker.label, meetingSegment.speakerLabel)
)

/**
 * What a line's voice is called, where that is known: the owner's name for it, or else the one the
 * meeting app showed speaking, or else the one speech-to-text inferred. Needs {@link namesLine}
 * joined.
 */
export const speakerNameColumn = sql<
  string | null
>`coalesce(${meetingSpeaker.ownerName}, ${meetingSpeaker.appName}, ${meetingSpeaker.inferredName})`

/** The columns of a transcript line, as every reader of one has it, with {@link namesLine} joined. */
export const lineColumns = {
  seq: meetingSegment.seq,
  capture: meetingSegment.capture,
  kind: meetingSegment.kind,
  track: meetingSegment.track,
  speakerLabel: meetingSegment.speakerLabel,
  speakerName: speakerNameColumn.as('speaker_name'),
  text: meetingSegment.text,
  startMs: meetingSegment.startMs,
  endMs: meetingSegment.endMs,
} as const
