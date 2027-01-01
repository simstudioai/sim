import { expectLinearGrowth } from '@sim/testing/helpers/scaling'
import { describe, it } from 'vitest'
import { mailAddress, mailParticipants } from '@/lib/knowledge/live/mail-headers'

describe('mail headers', () => {
  it.each([
    ['a sender of unclosed brackets', mailAddress, '<', ''],
    ['a recipient of spaces before a stray quote', mailParticipants, ' ', 'x"y'],
  ])('reads %s in linear time', (_name, read, unit, end) => {
    expectLinearGrowth((n) => {
      const header = `a${unit.repeat(n)}${end}`
      return () => read(header)
    }, 1000)
  })
})
