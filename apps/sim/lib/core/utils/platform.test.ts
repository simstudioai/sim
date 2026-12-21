import { describe, expect, it, vi } from 'vitest'
import { hasPrimaryModifier } from '@/lib/core/utils/platform'

function onPlatform(userAgent: string): void {
  vi.stubGlobal('window', {})
  vi.stubGlobal('navigator', { userAgent })
}

describe('hasPrimaryModifier', () => {
  it('leaves Control keys to text editing on macOS', () => {
    onPlatform('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)')
    expect(hasPrimaryModifier({ metaKey: false, ctrlKey: true })).toBe(false)
    expect(hasPrimaryModifier({ metaKey: true, ctrlKey: false })).toBe(true)
  })

  it('takes Control, not the Windows key, elsewhere', () => {
    onPlatform('Mozilla/5.0 (Windows NT 10.0; Win64; x64)')
    expect(hasPrimaryModifier({ metaKey: false, ctrlKey: true })).toBe(true)
    expect(hasPrimaryModifier({ metaKey: true, ctrlKey: false })).toBe(false)
  })
})
