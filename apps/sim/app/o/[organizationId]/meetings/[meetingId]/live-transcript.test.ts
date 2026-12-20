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
    speakerName: null,
    text: `line ${seq}`,
    startMs: seq * 1000,
    endMs: seq * 1000,
    ...overrides,
  }
}

function said(
  seq: number,
  text = `line ${seq}`,
  replacesSeq?: number
): DesktopMeetingTranscriptEvent {
  const { speakerLabel: _label, speakerName: _name, ...line } = stored(seq, { text })
  return { meetingId: 'meeting', type: 'line', ...line, replacesSeq }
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

  it('drops the name Sim read a line with once the recorder hears another voice in it', () => {
    const named = stored(0, { speakerLabel: 'Speaker 1', speakerName: 'Priya' })
    expect(withHeard([named], heard(speaker(0, 'Speaker 2')))[0]).toMatchObject({
      speakerLabel: 'Speaker 2',
      speakerName: null,
    })
    expect(withHeard([named], heard(speaker(0, 'Speaker 1')))[0]).toBe(named)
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

  describe('when a line was first sent under a number Sim had another line under', () => {
    const theirs = stored(5, { text: 'theirs', speakerLabel: 'Speaker 1' })
    const ours = stored(9, { text: 'ours' })
    const first = [said(5, 'ours'), speaker(5, 'Speaker 2')]
    const again = said(9, 'ours', 5)
    const named = speaker(9, 'Speaker 2')
    const shown = (...args: Parameters<typeof withHeard>) =>
      withHeard(...args).map(({ seq, text, speakerLabel }) => [seq, text, speakerLabel])

    it.each([
      ['none of it is', [], [[9, 'ours', 'Speaker 2']]],
      [
        'the other line is',
        [theirs],
        [
          [5, 'theirs', 'Speaker 1'],
          [9, 'ours', 'Speaker 2'],
        ],
      ],
      [
        'both lines are',
        [theirs, ours],
        [
          [5, 'theirs', 'Speaker 1'],
          [9, 'ours', 'Speaker 2'],
        ],
      ],
    ])('shows it once, under its new number, when %s stored', (_name, lines, expected) => {
      expect(shown(lines, heard(...first, again, named))).toEqual(expected)
      expect(shown(lines, heard(...first, named, again))).toEqual(expected)
    })

    it('follows it from one number to the next', () => {
      const transcript = heard(
        ...first,
        again,
        named,
        said(12, 'ours', 9),
        speaker(12, 'Speaker 2')
      )
      expect(shown([theirs, { ...ours, text: 'also theirs' }], transcript)).toEqual([
        [5, 'theirs', 'Speaker 1'],
        [9, 'also theirs', null],
        [12, 'ours', 'Speaker 2'],
      ])
      expect(shown([], transcript)).toEqual([[12, 'ours', 'Speaker 2']])
    })

    it('leaves alone what is being said meanwhile', () => {
      const { partials } = heard(
        ...first,
        { meetingId: 'meeting', type: 'partial', track: 'others', text: 'and then' },
        again
      )
      expect(partials.others).toBe('and then')
    })
  })
})
