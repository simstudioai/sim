import { describe, expect, it } from 'vitest'
import { acceptsCorrection, applyCorrections } from '@/lib/meetings/summary/corrections'

const accepts = (term: string, correction: string, snippet = `About ${correction} today`) =>
  acceptsCorrection({ term, correction }, [{ title: '', snippet }])

describe('acceptsCorrection', () => {
  it.each([
    ['hal yard', 'Halyard'],
    ['are vee tie', 'RVTAI'],
    ['dee bee tee', 'DBT'],
    ['kuber netties', 'Kubernetes'],
    ['Quadrent', 'Quadrant'],
    ['muller', 'Müller'],
  ])('takes %s as a mishearing of %s', (term, correction) => {
    expect(accepts(term, correction)).toBe(true)
  })

  it.each([
    ['a sentence', 'hal yard', 'Halyard is shutting down'],
    ['an added word', 'hal yard project', 'Halyard cut'],
    ['another word', 'hal yard', 'Zenith'],
    ['the opposite', 'approved', 'unapproved'],
    ['a different number', 'phase 2', 'phase 3'],
    ['an added number', 'hal yard', 'Halyard 40'],
    ['words that only share consonants', 'are vee tie', 'arrive at ado'],
    ['a longer name than was said', 'halyard', 'hal yard'],
    ['a link', 'hal yard', '[Halyard]'],
    ['a second line', 'hal yard', 'Hal\nyard'],
    ['nothing', 'hal yard', ''],
  ])('refuses %s', (_case, term, correction) => {
    expect(accepts(term, correction)).toBe(false)
  })

  it('refuses a spelling of any length over the limit', () => {
    const name = 'Halyard'.repeat(9)
    expect(accepts(name.toLowerCase(), name)).toBe(false)
  })

  it('refuses a spelling the results do not use as whole words', () => {
    expect(accepts('hal yard', 'Halyard', 'No such thing')).toBe(false)
    expect(accepts('hal yard', 'Halyard', 'Halyards')).toBe(false)
  })
})

describe('applyCorrections', () => {
  const answer = (text: string) => ({ gist: text, topics: [], nextSteps: [] })

  it('replaces whole words only, in any script, and never a replacement', () => {
    const { gist } = applyCorrections(answer('Ora, Orabel, Özora and ora. Aurora.'), [
      { term: 'ora', correction: 'Aurora' },
      { term: 'Aurora', correction: 'Ora' },
    ])
    expect(gist).toBe('Aurora, Orabel, Özora and Aurora. Ora.')
  })
})
