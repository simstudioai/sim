import { meetingSegment } from '@sim/db/schema'

/** The columns of a transcript line, as every reader of one has it. */
export const lineColumns = {
  seq: meetingSegment.seq,
  capture: meetingSegment.capture,
  kind: meetingSegment.kind,
  track: meetingSegment.track,
  speakerLabel: meetingSegment.speakerLabel,
  text: meetingSegment.text,
  startMs: meetingSegment.startMs,
  endMs: meetingSegment.endMs,
} as const
