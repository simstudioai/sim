import { describe, expect, it } from 'vitest'
import { withAlpha } from '@/lib/workspaces/colors'

describe('collaborator colours', () => {
  it('accepts hex colours from peers running an older client', () => {
    expect(withAlpha('#F472B6', 0.2)).toBe('rgba(244, 114, 182, 0.2)')
    expect(withAlpha('#000', 0.2)).toBe('rgba(0, 0, 0, 0.2)')
  })
})
