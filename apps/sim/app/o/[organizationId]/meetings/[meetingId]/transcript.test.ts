import { describe, expect, it } from 'vitest'
import type { TranscriptLine } from '@/lib/api/contracts/meetings'
import {
  matchingRows,
  meetingVoices,
  speakerName,
  transcriptRows,
  transcriptText,
  type Voices,
} from '@/app/o/[organizationId]/meetings/[meetingId]/transcript'

function line(seq: number, overrides: Partial<TranscriptLine> = {}): TranscriptLine {
  return {
    seq,
    capture: 1,
    kind: 'speech',
    track: 'me',
    speakerLabel: null,
    speakerName: null,
    text: 'words',
    startMs: seq * 1000,
    endMs: seq * 1000,
    ...overrides,
  }
}

const OWNER = { id: 'owner', name: 'Grace Okafor' }

function voices(...speakers: [label: string, name: string][]): Voices {
  return meetingVoices({
    isOwner: true,
    owner: OWNER,
    speakers: speakers.map(([label, name]) => ({ label, name, source: 'owner' as const })),
  })
}

const ME = voices()
const others = (
  seq: number,
  speakerLabel: string | null,
  overrides: Partial<TranscriptLine> = {}
) => line(seq, { track: 'others', speakerLabel, ...overrides })
const speakers = (rows: ReturnType<typeof transcriptRows>) =>
  rows.map((row) => (row.kind === 'speech' ? row.speaker : row.kind))

describe('transcriptRows', () => {
  it('marks a resume once, however late the lines from before it were uploaded', () => {
    const rows = transcriptRows(
      [line(0), line(1, { capture: 2 }), line(2), line(3, { capture: 2 }), line(4, { capture: 3 })],
      ME,
      null
    )
    expect(rows.filter(({ kind }) => kind === 'resumed')).toHaveLength(2)
    expect(new Set(rows.map(({ key }) => key)).size).toBe(rows.length)
  })

  it('says who is speaking again after a gap or a resume, and where the transcript filled up', () => {
    const rows = transcriptRows(
      [line(0), line(1), line(2, { kind: 'gap', text: '' }), line(3), line(4, { capture: 2 })],
      ME,
      90_000
    )
    expect(speakers(rows)).toEqual(['Me', null, 'gap', 'Me', 'resumed', 'Me', 'full'])
  })

  it('marks one stretch of lost sound once, however many sessions and tracks reported it', () => {
    const gap = (seq: number, track: TranscriptLine['track'], startMs: number, endMs: number) =>
      line(seq, { kind: 'gap', text: '', track, startMs, endMs })
    const rows = transcriptRows(
      [
        line(0),
        gap(1, 'me', 0, 2_000),
        gap(2, 'others', 0, 7_000),
        gap(3, 'me', 9_000, 24_000),
        gap(4, 'others', 6_000, 29_000),
        line(5, { startMs: 30_000, endMs: 31_000 }),
        gap(6, 'me', 40_000, 45_000),
      ],
      ME,
      null
    )
    expect(
      rows.map((row) => (row.kind === 'gap' ? [row.line.startMs, row.line.endMs] : row.kind))
    ).toEqual(['speech', [0, 29_000], 'speech', [40_000, 45_000]])
  })

  it('keeps an outage from before a resume apart from one after it', () => {
    const rows = transcriptRows(
      [
        line(0),
        line(1, { capture: 2 }),
        line(2, { capture: 2, kind: 'gap', text: '', startMs: 0, endMs: 5_000 }),
        line(3, { kind: 'gap', text: '', startMs: 60_000, endMs: 70_000 }),
      ],
      ME,
      null
    )
    expect(
      rows.map((row) => (row.kind === 'gap' ? [row.line.capture, row.line.endMs] : row.kind))
    ).toEqual(['speech', 'resumed', 'speech', [2, 5_000], [1, 70_000]])
  })
})

describe('who is speaking', () => {
  it.each([
    ['Grace Okafor', "Grace's mic"],
    ['  Grace  ', "Grace's mic"],
    ['James Lee', "James' mic"],
    ['', "Owner's mic"],
  ])('calls the microphone of %j %j to a recipient', (name, expected) => {
    const { microphone } = meetingVoices({
      isOwner: false,
      owner: { id: 'owner', name },
      speakers: [],
    })
    expect(microphone).toBe(expected)
  })

  it("names a voice by the meeting's word alone, whatever name its line was read with", () => {
    const named = voices(['Speaker 1', 'Priya'])
    expect(speakerName(others(0, 'Speaker 1', { speakerName: 'Pria' }), named)).toBe('Priya')
    expect(speakerName(others(0, 'Speaker 2', { speakerName: 'Sam' }), named)).toBe('Speaker 2')
    expect(speakerName(others(0, null), named)).toBe('Others')
  })

  it('never gives the microphone a name meant for the other people', () => {
    const named = voices(['Speaker 1', 'Priya'])
    expect(speakerName(line(0, { speakerLabel: 'Speaker 1', speakerName: 'Priya' }), named)).toBe(
      'Me'
    )
  })

  it('names a voice in every line once it is named, however each line was read', () => {
    const lines = [others(0, 'Speaker 1'), others(1, 'Speaker 1', { speakerName: 'Pria' })]
    expect(speakers(transcriptRows(lines, voices(['Speaker 1', 'Priya']), null))).toEqual([
      'Priya',
      null,
    ])
  })

  it('heads each voice once per turn, even two given the same name, so each can be renamed', () => {
    const lines = [
      others(0, 'Speaker 1'),
      others(1, 'Speaker 3'),
      others(2, 'Speaker 2'),
      line(3),
      others(4, 'Speaker 2'),
    ]
    const named = voices(['Speaker 1', 'Priya'], ['Speaker 3', 'Priya'])
    expect(speakers(transcriptRows(lines, named, null))).toEqual([
      'Priya',
      'Priya',
      'Speaker 2',
      'Me',
      'Speaker 2',
    ])
  })
})

describe('copying and searching', () => {
  it('copies the rows as the page shows them: one outage once, and where it resumed', () => {
    const text = transcriptText(
      [
        line(0, { text: 'hello' }),
        line(1, { kind: 'gap', text: '', startMs: 2_000, endMs: 5_000 }),
        others(2, null, { kind: 'gap', text: '', startMs: 3_000, endMs: 6_000 }),
        others(3, 'Speaker 1', { capture: 2, text: 'back again' }),
      ],
      voices(['Speaker 1', 'Priya']),
      null
    )
    expect(text).toBe(
      [
        '[0:00] Me: hello',
        '[0:02] (not transcribed)',
        '(resumed)',
        '[0:03] Priya: back again',
      ].join('\n')
    )
  })

  it('finds a voice by its name as well as by what it said', () => {
    const lines = [others(0, 'Speaker 1', { text: 'budget is fine' }), line(1, { text: 'ok' })]
    const found = (search: string) =>
      matchingRows(lines, voices(['Speaker 1', 'Priya']), search).map(({ key }) => key)
    expect(found('priya budget')).toEqual(['line-0'])
    expect(found('me ok')).toEqual(['line-1'])
    expect(found('priya ok')).toEqual([])
  })
})
