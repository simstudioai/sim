import type { DesktopMeetingTrack, DesktopMeetingTranscriptEvent } from '@sim/desktop-bridge'
import type { TranscriptLine } from '@/lib/api/contracts/meetings'

/** What this Mac's recorder has said since the page opened. */
export interface LiveTranscript {
  lines: ReadonlyMap<number, TranscriptLine>
  /** Who spoke each line; a name can arrive before this page has its line. */
  speakers: ReadonlyMap<number, string>
  /** What is being said right now, on each track. */
  partials: Readonly<Partial<Record<DesktopMeetingTrack, string>>>
}

export const NOTHING_HEARD: LiveTranscript = {
  lines: new Map(),
  speakers: new Map(),
  partials: {},
}

export function hear(heard: LiveTranscript, event: DesktopMeetingTranscriptEvent): LiveTranscript {
  switch (event.type) {
    case 'partial':
      return { ...heard, partials: { ...heard.partials, [event.track]: event.text } }
    case 'speaker':
      return { ...heard, speakers: new Map(heard.speakers).set(event.seq, event.speakerLabel) }
    case 'line': {
      const { seq, capture, kind, track, text, startMs, endMs, replacesSeq } = event
      const line = {
        seq,
        capture,
        kind,
        track,
        speakerLabel: null,
        speakerName: null,
        text,
        startMs,
        endMs,
      }
      const lines = new Map(heard.lines).set(seq, line)
      if (replacesSeq === undefined) {
        // A settled line replaces its track's in-progress text.
        return { ...heard, lines, partials: { ...heard.partials, [track]: undefined } }
      }
      const speakers = new Map(heard.speakers)
      lines.delete(replacesSeq)
      speakers.delete(replacesSeq)
      return { ...heard, lines, speakers }
    }
  }
}

/**
 * The transcript as Sim stores it, with what was heard since. Where both have a line Sim's is the
 * true one: the recorder gives its line another number when that one turns out to be taken.
 */
export function withHeard(
  stored: readonly TranscriptLine[],
  { lines, speakers }: Pick<LiveTranscript, 'lines' | 'speakers'>
): readonly TranscriptLine[] {
  if (lines.size === 0 && speakers.size === 0) return stored
  const merged = new Map(lines)
  for (const line of stored) merged.set(line.seq, line)
  return [...merged.values()]
    .map((line) => {
      const heard = lines.get(line.seq)
      if (heard && heard.text !== line.text) return line
      const speakerLabel = speakers.get(line.seq) ?? line.speakerLabel
      // A name Sim gave the line was for its other label.
      return speakerLabel === line.speakerLabel
        ? line
        : { ...line, speakerLabel, speakerName: null }
    })
    .sort((a, b) => a.seq - b.seq)
}
