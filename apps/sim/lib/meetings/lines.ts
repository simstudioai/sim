import { meetingSegment, meetingSpeaker } from '@sim/db/schema'
import { sql } from 'drizzle-orm'

/**
 * What a line's voice is called, where that is known: the owner's name for it, or else the one
 * speech-to-text inferred.
 */
export const speakerNameColumn = sql<string | null>`(
  SELECT coalesce(${meetingSpeaker.ownerName}, ${meetingSpeaker.inferredName})
  FROM ${meetingSpeaker}
  WHERE ${meetingSpeaker.meetingId} = ${meetingSegment.meetingId}
    AND ${meetingSpeaker.label} = ${meetingSegment.speakerLabel}
)`

/** The columns of a transcript line, as every reader of one has it. */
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
