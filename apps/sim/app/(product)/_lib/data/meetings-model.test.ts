import type { DesktopMeetingTranscriptEvent } from '@sim/desktop-bridge'
import { describe, expect, it } from 'vitest'
import type { TranscriptLine } from '@/lib/api/contracts/meetings'
import { getBaseUrl } from '@/lib/core/utils/urls'
import {
  hear,
  linkedLine,
  microphoneName,
  NOTHING_HEARD,
  transcriptRows,
  withHeard,
} from '@/app/(product)/_lib/data/meetings-model'

function line(seq: number, overrides: Partial<TranscriptLine> = {}): TranscriptLine {
  return {
    seq,
    capture: 1,
    kind: 'speech',
    track: 'me',
    speakerLabel: null,
    text: 'words',
    startMs: seq * 1000,
    endMs: seq * 1000,
    ...overrides,
  }
}

describe('transcriptRows', () => {
  it('marks a resume once, however late the lines from before it were uploaded', () => {
    const rows = transcriptRows(
      [line(0), line(1, { capture: 2 }), line(2), line(3, { capture: 2 }), line(4, { capture: 3 })],
      'Me',
      null
    )
    expect(rows.filter(({ kind }) => kind === 'resumed')).toHaveLength(2)
    expect(new Set(rows.map(({ key }) => key)).size).toBe(rows.length)
  })

  it('says who is speaking again after a gap or a resume, and where the transcript filled up', () => {
    const rows = transcriptRows(
      [line(0), line(1), line(2, { kind: 'gap', text: '' }), line(3), line(4, { capture: 2 })],
      'Me',
      90_000
    )
    expect(rows.map((row) => (row.kind === 'speech' ? row.speaker : row.kind))).toEqual([
      'Me',
      null,
      'gap',
      'Me',
      'resumed',
      'Me',
      'full',
    ])
  })
})

describe('microphoneName', () => {
  it.each([
    ['Grace Okafor', "Grace's mic"],
    ['  Grace  ', "Grace's mic"],
    ['James Lee', "James' mic"],
    ['', "Owner's mic"],
  ])('calls the microphone of %j %j to a recipient', (name, expected) => {
    expect(microphoneName({ isOwner: false, owner: { id: 'owner', name } })).toBe(expected)
  })
})

const PATH = '/o/org-1/meetings/meeting-1'

describe('linkedLine', () => {
  it.each([
    ['a line of this meeting', `${getBaseUrl()}${PATH}?line=412`, 412],
    ['a line of this meeting, by its path', `${PATH}?line=0`, 0],
    ['another site with the same path', `https://example.com${PATH}?line=412`, null],
    ['another meeting', `${getBaseUrl()}/o/org-1/meetings/meeting-2?line=412`, null],
    ['no line', `${getBaseUrl()}${PATH}`, null],
    ['something that is no line', `${getBaseUrl()}${PATH}?line=4e2`, null],
  ])('reads %s', (_name, href, line) => {
    expect(linkedLine(href, PATH)).toBe(line)
  })
})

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

function said(
  seq: number,
  text = `line ${seq}`,
  replacesSeq?: number
): DesktopMeetingTranscriptEvent {
  const { speakerLabel: _, ...line } = stored(seq, { text })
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
