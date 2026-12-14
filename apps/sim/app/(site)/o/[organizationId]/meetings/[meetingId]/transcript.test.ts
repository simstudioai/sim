import { describe, expect, it } from 'vitest'
import type { TranscriptLine } from '@/lib/api/contracts/meetings'
import {
  microphoneName,
  transcriptRows,
} from '@/app/(site)/o/[organizationId]/meetings/[meetingId]/transcript'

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
