import { describe, expect, it } from 'vitest'
import { BATCH_KEYTERM_LIMITS, type KeytermSources, meetingKeyterms } from '@/lib/meetings/keyterms'

const sources = (overrides: Partial<KeytermSources> = {}): KeytermSources => ({
  ownerName: 'Ada Lovelace',
  attendeeNames: [],
  organizationName: 'Acme',
  title: null,
  ...overrides,
})

describe('meetingKeyterms', () => {
  it('names each person once, before the organization and the title', () => {
    expect(
      meetingKeyterms(
        sources({
          attendeeNames: ['Grace Hopper', null, 'ada lovelace', '  Grace   Hopper '],
          title: 'Acme roadmap',
        })
      )
    ).toEqual(['Ada Lovelace', 'Grace Hopper', 'Acme', 'Acme roadmap'])
  })

  it('leaves out what would bias nothing: blanks, single characters, sentences, control text', () => {
    expect(
      meetingKeyterms(
        sources({
          attendeeNames: [
            '',
            'Q',
            'x'.repeat(51),
            'Zed\u0000\u200bBrown',
            "Seán O'Brien 🎉",
            '🎉🎉',
          ],
          title: 'A',
        })
      )
    ).toEqual(['Ada Lovelace', 'Zed Brown', "Seán O'Brien", 'Acme'])
  })

  it('stops at the provider’s limits, keeping the most important terms', () => {
    const many = Array.from({ length: 150 }, (_, i) => `Person ${i}`)
    const terms = meetingKeyterms(sources({ attendeeNames: many }))
    expect(terms[0]).toBe('Ada Lovelace')
    expect(terms.length).toBeLessThanOrEqual(100)
    expect(terms.join('').length).toBeLessThanOrEqual(1_000)
    expect(terms).not.toContain('Acme')

    const long = Array.from({ length: 30 }, (_, i) => `${'n'.repeat(45)}${i}`)
    const capped = meetingKeyterms(sources({ attendeeNames: long }))
    expect(capped.join('').length).toBeLessThanOrEqual(1_000)
    expect(capped.length).toBeLessThan(30)
  })

  it('takes every person a batch request can, past the realtime limits', () => {
    const many = Array.from({ length: 150 }, (_, i) => `${'n'.repeat(30)} Person ${i}`)
    const terms = meetingKeyterms(sources({ attendeeNames: many }), BATCH_KEYTERM_LIMITS)
    expect(terms).toHaveLength(152)
    expect(terms.at(-1)).toBe('Acme')
  })

  it('leaves out a batch term of more than five words, which ElevenLabs refuses', () => {
    expect(
      meetingKeyterms(
        sources({ attendeeNames: ['Maria de la Cruz Santos', 'Maria de la Cruz Santos Ruiz'] }),
        BATCH_KEYTERM_LIMITS
      )
    ).toEqual(['Ada Lovelace', 'Maria de la Cruz Santos', 'Acme'])
  })
})
