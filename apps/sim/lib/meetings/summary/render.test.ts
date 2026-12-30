import { describe, expect, it } from 'vitest'
import type { SummaryInput } from '@/lib/meetings/summary/prompt'
import { renderSummary } from '@/lib/meetings/summary/render'
import type { SummaryAnswer } from '@/lib/meetings/summary/schema'

const spoken = (seq: number, startMs: number) => ({
  seq,
  kind: 'speech' as const,
  track: 'others' as const,
  speakerLabel: 'Speaker 1',
  speakerName: null,
  text: 'words',
  startMs,
  endMs: startMs + 1_000,
})

const input: SummaryInput = {
  title: 'Sync',
  startedAt: new Date('2026-01-05T17:00:00Z'),
  timeZone: 'UTC',
  ownerName: 'Grace Okafor',
  description: null,
  attendees: [],
  ownAddress: null,
  notes: 'call the vendor',
  lines: [spoken(1, 60_000), spoken(2, 120_000), spoken(3, 180_000)],
  givenNames: [],
  transcriptFullAtMs: null,
  url: 'https://sim.test/m/1',
}

const answer = (nextSteps: SummaryAnswer['nextSteps']): SummaryAnswer => ({
  title: 'Sync',
  gist: 'A sync.',
  topics: [],
  nextSteps,
  nextStepsHeading: 'Next steps',
  fromNotesLabel: 'from notes',
})

describe('renderSummary', () => {
  it('lists next steps in the order they were said, those only in the notes last', () => {
    const { body } = renderSummary(
      answer([
        { owner: '', task: 'third', line: 3 },
        { owner: '', task: 'from the notes', line: null },
        { owner: '', task: 'first', line: 1 },
        { owner: '', task: 'second', line: 2 },
      ]),
      input
    )
    const tasks = body.split('\n').flatMap((row) => row.match(/^- (\w+(?: \w+)*)/)?.[1] ?? [])
    expect(tasks).toEqual(['first', 'second', 'third', 'from the notes'])
  })
})
