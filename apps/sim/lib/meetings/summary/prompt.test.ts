import { describe, expect, it } from 'vitest'
import { draftPrompt, type SummaryInput, type SummaryLine } from '@/lib/meetings/summary/prompt'

const PRIYA = { name: 'Priya', email: 'priya@partner.test' }
const SAM = { name: null, email: 'sam@partner.test' }

const said = (track: SummaryLine['track'], speakerLabel: string | null): SummaryLine => ({
  seq: 1,
  kind: 'speech',
  track,
  speakerLabel,
  text: 'Hello',
  startMs: 0,
  endMs: 1_000,
})

const input = (values: Partial<SummaryInput>): SummaryInput => ({
  title: 'Pricing',
  startedAt: new Date('2026-12-01T17:00:00Z'),
  timeZone: 'UTC',
  ownerName: 'Ada',
  ownerAddresses: ['ada@example.com', 'ada@calendar.test'],
  description: null,
  attendees: [{ name: 'Ada', email: 'ada@example.com' }, PRIYA],
  notes: null,
  lines: [said('me', null), said('others', 'Speaker 1'), said('others', 'Speaker 1')],
  transcriptFullAtMs: null,
  url: 'https://sim.example.com/meetings/m1',
  ...values,
})

/** Who the prompt says the other voice is, if anyone. */
const otherSpeaker = (values: Partial<SummaryInput>) =>
  draftPrompt(input(values), '').match(/<other-speaker-[\w-]+>\n(.*)\n/)?.[1] ?? null

describe('the other voice in a meeting of two', () => {
  it('is the one other person invited, however the owner is listed', () => {
    expect(otherSpeaker({})).toBe('Priya (priya@partner.test)')
    expect(otherSpeaker({ attendees: [PRIYA] })).toBe('Priya (priya@partner.test)')
    expect(otherSpeaker({ attendees: [{ name: null, email: 'ada@calendar.test' }, SAM] })).toBe(
      'sam@partner.test'
    )
    expect(otherSpeaker({ ownerAddresses: ['Ada@Example.com'] })).toBe('Priya (priya@partner.test)')
  })

  it.each([
    ['nobody else was invited', { attendees: [] }],
    ['two others were invited', { attendees: [PRIYA, SAM] }],
    ['the owner is not known among them', { ownerAddresses: ['someone@else.test'] }],
    [
      'two voices were heard',
      { lines: [said('others', 'Speaker 1'), said('others', 'Speaker 2')] },
    ],
    ['no voice was told apart', { lines: [said('others', null)] }],
    ['only the owner spoke', { lines: [said('me', 'Speaker 1')] }],
    [
      'the other voice was lost',
      { lines: [{ ...said('others', 'Speaker 1'), kind: 'gap' as const }] },
    ],
  ])('is nobody when %s', (_case, values) => {
    expect(otherSpeaker(values)).toBeNull()
  })
})
