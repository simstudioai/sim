import { describe, expect, it } from 'vitest'
import {
  draftPrompt,
  formatLine,
  type SummaryInput,
  type SummaryLine,
} from '@/lib/meetings/summary/prompt'

const ADA = { name: 'Ada', email: 'ada@example.com' }
const PRIYA = { name: 'Priya', email: 'priya@partner.test' }
const SAM = { name: null, email: 'sam@partner.test' }

const said = (track: SummaryLine['track'], speakerLabel: string | null): SummaryLine => ({
  seq: 1,
  kind: 'speech',
  track,
  speakerLabel,
  speakerName: null,
  text: 'Hello',
  startMs: 0,
  endMs: 1_000,
})

const input = (values: Partial<SummaryInput>): SummaryInput => ({
  title: 'Pricing',
  startedAt: new Date('2026-12-01T17:00:00Z'),
  timeZone: 'UTC',
  ownerName: 'Ada',
  description: null,
  attendees: [ADA, PRIYA],
  ownAddress: ADA.email,
  notes: null,
  lines: [said('me', null), said('others', 'Speaker 1'), said('others', 'Speaker 1')],
  givenNames: [],
  transcriptFullAtMs: null,
  url: 'https://sim.example.com/meetings/m1',
  ...values,
})

/** Who the prompt says the other voice most likely is, if anyone. */
const otherSpeaker = (values: Partial<SummaryInput>) =>
  draftPrompt(input(values), '').match(/<other-speaker-[\w-]+>\n(.*)\n/)?.[1] ?? null

describe('the other voice in a meeting of two', () => {
  it('is the one other person invited, whether or not the owner is listed', () => {
    expect(otherSpeaker({})).toBe('Priya (priya@partner.test)')
    expect(otherSpeaker({ attendees: [SAM] })).toBe('sam@partner.test')
  })

  it.each([
    ['nobody else was invited', { attendees: [ADA] }],
    ['two others were invited', { attendees: [ADA, PRIYA, SAM] }],
    ['the owner is not known', { ownAddress: null }],
    [
      'the owner is not known and only one person is listed',
      { attendees: [ADA], ownAddress: null },
    ],
    [
      'two voices were heard',
      { lines: [said('others', 'Speaker 1'), said('others', 'Speaker 2')] },
    ],
    ['no voice was told apart', { lines: [said('others', null)] }],
    [
      'the other voice already has a name',
      { lines: [{ ...said('others', 'Speaker 1'), speakerName: 'Priya Rao' }] },
    ],
    [
      'one of two voices has a name',
      {
        lines: [
          { ...said('others', 'Speaker 1'), speakerName: 'Priya Rao' },
          said('others', 'Speaker 2'),
        ],
      },
    ],
    ['only the owner spoke', { lines: [said('me', 'Speaker 1')] }],
    [
      'the other voice was lost',
      { lines: [{ ...said('others', 'Speaker 1'), kind: 'gap' as const }] },
    ],
  ])('is nobody when %s', (_case, values) => {
    expect(otherSpeaker(values)).toBeNull()
  })
})

describe('a named voice', () => {
  it('speaks under its name, not its label', () => {
    const line = formatLine({ ...said('others', 'Speaker 2'), speakerName: 'Priya Rao' }, 'Ada')
    expect(line).toContain('Priya Rao: Hello')
    expect(line).not.toContain('Speaker 2')
  })
})
