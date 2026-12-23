import { describe, expect, it } from 'vitest'
import { avatarInitial } from './initial'

describe('avatarInitial', () => {
  it('skips a leading emoji instead of splitting its surrogate pair', () => {
    expect(avatarInitial('🚀 Launch crew')).toBe('L')
  })

  it('skips markup punctuation to reach the first letter', () => {
    expect(avatarInitial('<b>x</b>')).toBe('B')
  })

  it('keeps a whole emoji when the name has no letter or digit', () => {
    expect(avatarInitial('👩‍💻')).toBe('👩‍💻')
  })
})
