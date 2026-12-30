import { expectLinearGrowth } from '@sim/testing/helpers/scaling'
import { describe, expect, it } from 'vitest'
import { convertSquareBracketsToTwiML } from '@/lib/webhooks/utils'

describe('convertSquareBracketsToTwiML', () => {
  it('converts tags with attributes and leaves an unclosed bracket as text', () => {
    expect(convertSquareBracketsToTwiML('[Say voice="alice"]Hi [there[/Say]')).toBe(
      '<Say voice="alice">Hi [there</Say>'
    )
  })

  it('converts a run of unclosed brackets in linear time', () => {
    expectLinearGrowth((n) => {
      const twiml = '['.repeat(n)
      return () => convertSquareBracketsToTwiML(twiml)
    }, 4000)
  })
})
