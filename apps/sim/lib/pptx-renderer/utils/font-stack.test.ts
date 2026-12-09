import { describe, expect, it } from 'vitest'
import { cssFontStack } from '@/lib/pptx-renderer/utils/font-stack'

describe('cssFontStack', () => {
  it('sends explicitly sans-named serif-suffixed families to sans-serif', () => {
    expect(cssFontStack('Open Sans')).toBe('"Open Sans", sans-serif')
    expect(cssFontStack('Liberation Serif')).toBe('"Liberation Serif", serif')
  })
})
