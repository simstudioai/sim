import type { Meeting, TranscriptLine } from '@/lib/api/contracts/meetings'
import { formatOffset } from '@/app/o/[organizationId]/meetings/format'

export type TranscriptRow =
  | { kind: 'resumed'; key: string }
  | { kind: 'gap'; key: string; line: TranscriptLine }
  /** `speaker` is null when the same voice is still talking. */
  | { kind: 'speech'; key: string; line: TranscriptLine; speaker: string | null }

/**
 * What the owner's microphone is called. To anyone else "Me" would mean themselves, and the owner's
 * bare name would claim they said everything a microphone in a room heard.
 */
export function microphoneName({ isOwner, owner }: Pick<Meeting, 'isOwner' | 'owner'>): string {
  if (isOwner) return 'Me'
  const firstName = owner.name.trim().split(/\s+/)[0] || 'Owner'
  return `${firstName}${/s$/i.test(firstName) ? "'" : "'s"} mic`
}

function speakerName({ track, speakerLabel }: TranscriptLine, microphone: string): string {
  return track === 'me' ? microphone : (speakerLabel ?? 'Others')
}

export function lineKey(seq: number): string {
  return `line-${seq}`
}

/** The whole transcript as it is read, with where it was resumed and who is speaking. */
export function transcriptRows(
  lines: readonly TranscriptLine[],
  microphone: string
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
      rows.push({ kind: 'gap', key, line })
      speaking = null
      continue
    }
    const speaker = speakerName(line, microphone)
    rows.push({ kind: 'speech', key, line, speaker: speaker === speaking ? null : speaker })
    speaking = speaker
  }
  return rows
}

/** Only the lines with every word of the search. */
export function matchingRows(
  lines: readonly TranscriptLine[],
  microphone: string,
  search: string
): TranscriptRow[] {
  const terms = search.toLowerCase().split(/\s+/)
  return lines.flatMap((line) => {
    const text = line.text.toLowerCase()
    return line.kind === 'speech' && terms.every((term) => text.includes(term))
      ? [
          {
            kind: 'speech' as const,
            key: lineKey(line.seq),
            line,
            speaker: speakerName(line, microphone),
          },
        ]
      : []
  })
}

/** The transcript as plain text, for copying. */
export function transcriptText(lines: readonly TranscriptLine[], microphone: string): string {
  return lines
    .map((line) =>
      line.kind === 'gap'
        ? `[${formatOffset(line.startMs)}] (not transcribed)`
        : `[${formatOffset(line.startMs)}] ${speakerName(line, microphone)}: ${line.text}`
    )
    .join('\n')
}
