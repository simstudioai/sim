import { compareStrings } from '@sim/utils/string'
import { describe, expect, it } from 'vitest'
import { compareCodePoints } from '@/lib/core/utils/collation'

describe('compareCodePoints', () => {
  it('orders like PostgreSQL COLLATE "C" where code-unit order disagrees', () => {
    // UTF-16 puts the emoji (D83D…) before the full-width letter (FF21); UTF-8 bytes and code points do not.
    const fullWidth = '\uFF21lice'
    const emoji = '\u{1F600} Alex'
    expect(compareStrings(emoji, fullWidth)).toBe(-1)
    expect([emoji, fullWidth].sort(compareCodePoints)).toEqual([fullWidth, emoji])
    expect(
      [emoji, fullWidth, 'b', 'a', 'ab', '']
        .sort(compareCodePoints)
        .map((value) => Buffer.from(value).toString('hex'))
    ).toEqual(
      [emoji, fullWidth, 'b', 'a', 'ab', '']
        .map((value) => Buffer.from(value))
        .sort(Buffer.compare)
        .map((value) => value.toString('hex'))
    )
    expect(compareCodePoints('same', 'same')).toBe(0)
  })
})
