import type { DesktopMeetingTranscriptEvent } from '@sim/desktop-bridge'
import { describe, expect, it } from 'vitest'
import type { TranscriptLine } from '@/lib/api/contracts/meetings'
import {
  hear,
  NOTHING_HEARD,
  withHeard,
} from '@/app/o/[organizationId]/meetings/[meetingId]/live-transcript'

function stored(seq: number, overrides: Partial<TranscriptLine> = {}): TranscriptLine {
  return {
    seq,
    capture: 1,
    kind: 'speech',
    track: 'others',
    speakerLabel: null,
    text: `line ${seq}`,
    startMs: seq * 1000,
    endMs: seq * 1000,
    ...overrides,
  }
}

function said(seq: number, text = `line ${seq}`): DesktopMeetingTranscriptEvent {
  const { speakerLabel: _, ...line } = stored(seq, { text })
  return { meetingId: 'meeting', type: 'line', ...line }
}

function speaker(seq: number, speakerLabel: string): DesktopMeetingTranscriptEvent {
  return { meetingId: 'meeting', type: 'speaker', seq, speakerLabel }
}

const heard = (...events: DesktopMeetingTranscriptEvent[]) => events.reduce(hear, NOTHING_HEARD)
const texts = (lines: readonly TranscriptLine[]) => lines.map(({ text }) => text)

describe('a live transcript', () => {
  it('shows each line once, in order, across what was stored while the page was away', () => {
    const lines = withHeard(
      [stored(0), stored(1), stored(3)],
      heard(said(4), said(3), said(2), said(4))
    )
    expect(texts(lines)).toEqual(['line 0', 'line 1', 'line 2', 'line 3', 'line 4'])
  })

  it("names a line's speaker, whether the name comes before the line or after", () => {
    const transcript = heard(speaker(0, 'Speaker 1'), said(0), said(1), speaker(1, 'Speaker 2'))
    const names = (lines: readonly TranscriptLine[]) => lines.map((line) => line.speakerLabel)
    expect(names(withHeard([], transcript))).toEqual(['Speaker 1', 'Speaker 2'])
    expect(names(withHeard([stored(0), stored(1)], transcript))).toEqual(['Speaker 1', 'Speaker 2'])
  })

  it('keeps the name it is given when nothing newer was heard', () => {
    const [line] = withHeard([stored(0, { speakerLabel: 'Speaker 1' })], heard(said(1)))
    expect(line.speakerLabel).toBe('Speaker 1')
  })

  it("takes Sim's word for a number two lines were given, speaker included", () => {
    const [line] = withHeard(
      [stored(0, { text: 'stored', speakerLabel: 'Speaker 1' })],
      heard(said(0, 'heard'), speaker(0, 'Speaker 2'))
    )
    expect(line).toMatchObject({ text: 'stored', speakerLabel: 'Speaker 1' })
  })

  it('drops the words being said once they are a line, and not the other side’s', () => {
    const partial = (track: 'me' | 'others', text: string): DesktopMeetingTranscriptEvent => ({
      meetingId: 'meeting',
      type: 'partial',
      track,
      text,
    })
    const { partials } = heard(partial('me', 'and I'), partial('others', 'line'), said(0))
    expect(partials).toEqual({ me: 'and I', others: undefined })
  })
})
