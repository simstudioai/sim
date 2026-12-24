import { describe, expect, it } from 'vitest'
import { analyzeIcon } from './check-bare-icons'

describe('check-bare-icons analyzeIcon', () => {
  it('flags a monochrome icon that vanishes on one theme', () => {
    expect(analyzeIcon("<path fill='#FFFFFF' d='M0 0' /><path fill='#fafafa' />").hazard).toBe(
      'light'
    )
    expect(analyzeIcon('<path fill="#000" /><circle stroke="#111111" />').hazard).toBe('dark')
  })

  it('passes currentColor, gradients, multi-colour marks and icons with no literal fill', () => {
    expect(analyzeIcon("<path fill='currentColor' /><path fill='#fff' />").hazard).toBeNull()
    expect(analyzeIcon("<linearGradient /><path fill='url(#g)' />").hazard).toBeNull()
    expect(analyzeIcon("<path fill='#fff' /><path fill='#4285F4' />").hazard).toBeNull()
    expect(analyzeIcon("<path fill='none' d='M0 0' />").hazard).toBeNull()
  })
})
