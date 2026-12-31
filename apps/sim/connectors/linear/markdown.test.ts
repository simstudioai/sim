import { expectLinearGrowth } from '@sim/testing/helpers/scaling'
import { describe, expect, it } from 'vitest'
import { markdownToPlainText } from '@/connectors/linear/markdown'

describe('markdownToPlainText', () => {
  it.each([
    ['image openers that never close', '![]('],
    ['image openers without a label end', '!['],
    ['link openers without a label end', '['],
    ['link openers that never close', '[]('],
    ['escaped brackets', '\\['],
    ['blank lines', '\n'],
  ])('reads %s in linear time', (_name, unit) => {
    expectLinearGrowth((n) => {
      const text = `${unit.repeat(n)}x`
      return () => markdownToPlainText(text)
    }, 100)
  })

  it('keeps escaped brackets in a link label', () => {
    expect(markdownToPlainText('[Use \\[ to \\[search\\]](https://example.com) now')).toBe(
      'Use \\[ to \\[search\\] now'
    )
  })

  it('keeps the link after an escaped exclamation mark, and still drops an image after an escaped backslash', () => {
    expect(markdownToPlainText('Done\\![notes](https://example.com) \\\\![logo](l.png) end')).toBe(
      'Done\\!notes \\\\ end'
    )
  })

  it('keeps the text around an unclosed image or link', () => {
    expect(markdownToPlainText('a ![b](c\nd [e](f\ng [h](i) ![j](k) l')).toBe(
      'a ![b](c d [e](f g h l'
    )
  })
})
