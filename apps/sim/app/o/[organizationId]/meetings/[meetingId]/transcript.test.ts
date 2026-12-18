import { describe, expect, it } from 'vitest'
import type { TranscriptLine } from '@/lib/api/contracts/meetings'
import {
  microphoneName,
  transcriptRows,
} from '@/app/o/[organizationId]/meetings/[meetingId]/transcript'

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
      'Me',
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
      'Me',
      null
    )
    expect(
      rows.map((row) => (row.kind === 'gap' ? [row.line.capture, row.line.endMs] : row.kind))
    ).toEqual(['speech', 'resumed', 'speech', [2, 5_000], [1, 70_000]])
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
