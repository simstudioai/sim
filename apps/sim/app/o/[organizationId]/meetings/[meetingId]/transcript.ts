import { formatElapsed } from '@sim/utils/formatting'
import type { Meeting, TranscriptLine } from '@/lib/api/contracts/meetings'

export type TranscriptRow =
  | { kind: 'resumed'; key: string }
  | { kind: 'gap'; key: string; line: TranscriptLine }
  /** The transcript reached its size limit. */
  | { kind: 'full'; key: string; atMs: number }
  /** `speaker` is null when the same voice is still talking. */
  | { kind: 'speech'; key: string; line: TranscriptLine; speaker: string | null }

/**
 * What the owner's microphone is called. To anyone else "Me" would mean themselves, and the owner's
 * bare name would claim they said everything a microphone in a room heard.
 */
function microphoneName({ isOwner, owner }: Pick<Meeting, 'isOwner' | 'owner'>): string {
  if (isOwner) return 'Me'
  const firstName = owner.name.trim().split(/\s+/)[0] || 'Owner'
  return `${firstName}${/s$/i.test(firstName) ? "'" : "'s"} mic`
}

/** What a transcript calls its voices: the owner's microphone, and the other people by label. */
export interface Voices {
  microphone: string
  /** The meeting's word on who each label is, which lines read before a name was given lack. */
  names: ReadonlyMap<string, string>
}

export function meetingVoices(meeting: Pick<Meeting, 'isOwner' | 'owner' | 'speakers'>): Voices {
  return {
    microphone: microphoneName(meeting),
    names: new Map(meeting.speakers.map(({ label, name }) => [label, name])),
  }
}

/** The meeting's names are the one source, so lines heard live and read earlier agree. */
export function speakerName(
  { track, speakerLabel }: Pick<TranscriptLine, 'track' | 'speakerLabel'>,
  { microphone, names }: Voices
): string {
  if (track === 'me') return microphone
  if (speakerLabel === null) return 'Others'
  return names.get(speakerLabel) ?? speakerLabel
}

export function lineKey(seq: number): string {
  return `line-${seq}`
}

/**
 * The whole transcript as it is read, with where it was resumed, who is speaking, and where it
 * stopped being kept. Each voice is headed when its turn starts, even one sharing a name.
 */
export function transcriptRows(
  lines: readonly TranscriptLine[],
  voices: Voices,
  fullAtMs: number | null
): TranscriptRow[] {
  const rows: TranscriptRow[] = []
  let capture = lines[0]?.capture ?? 0
  let speaking: string | null = null
  for (const line of lines) {
    // A line from before the meeting resumed can be uploaded, and so numbered, after it did.
    if (line.capture > capture) {
      rows.push({ kind: 'resumed', key: `resumed-${line.capture}` })
      capture = line.capture
      speaking = null
    }
    const key = lineKey(line.seq)
    if (line.kind === 'gap') {
      // Each failed session, on each track, reports its own part of one outage.
      const previous = rows.at(-1)
      if (previous?.kind === 'gap' && previous.line.capture === line.capture) {
        previous.line = {
          ...previous.line,
          startMs: Math.min(previous.line.startMs, line.startMs),
          endMs: Math.max(previous.line.endMs, line.endMs),
        }
        continue
      }
      rows.push({ kind: 'gap', key, line })
      speaking = null
      continue
    }
    const speaker = speakerName(line, voices)
    // By voice, not name: each voice keeps a heading, and so a way to rename it.
    const voice = `${line.track}:${line.speakerLabel}:${speaker}`
    rows.push({ kind: 'speech', key, line, speaker: voice === speaking ? null : speaker })
    speaking = voice
  }
  if (fullAtMs !== null) rows.push({ kind: 'full', key: 'full', atMs: fullAtMs })
  return rows
}

/** Only the lines with every word of the search, in what was said or who said it. */
export function matchingRows(
  lines: readonly TranscriptLine[],
  voices: Voices,
  search: string
): TranscriptRow[] {
  const terms = search.toLowerCase().split(/\s+/)
  return lines.flatMap((line) => {
    if (line.kind !== 'speech') return []
    const speaker = speakerName(line, voices)
    const text = `${speaker} ${line.text}`.toLowerCase()
    return terms.every((term) => text.includes(term))
      ? [{ kind: 'speech' as const, key: lineKey(line.seq), line, speaker }]
      : []
  })
}

/** The transcript as plain text, for copying: the rows as they are read, each line with its voice. */
export function transcriptText(
  lines: readonly TranscriptLine[],
  voices: Voices,
  fullAtMs: number | null
): string {
  return transcriptRows(lines, voices, fullAtMs)
    .map((row) => {
      switch (row.kind) {
        case 'resumed':
          return '(resumed)'
        case 'gap':
          return `[${formatElapsed(row.line.startMs)}] (not transcribed)`
        case 'full':
          return `[${formatElapsed(row.atMs)}] (transcript full)`
        case 'speech':
          return `[${formatElapsed(row.line.startMs)}] ${speakerName(row.line, voices)}: ${row.line.text}`
      }
    })
    .join('\n')
}
