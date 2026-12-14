/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { syncThemeToNextThemes } from '@/lib/core/utils/theme'

describe('syncThemeToNextThemes', () => {
  afterEach(() => {
    localStorage.clear()
    document.documentElement.classList.remove('light', 'dark')
  })

  it('leaves document classes to the active theme provider', () => {
    localStorage.setItem('sim-theme', 'dark')
    document.documentElement.classList.add('light')
    const dispatchEvent = vi.spyOn(window, 'dispatchEvent')

    syncThemeToNextThemes('dark')

    expect(dispatchEvent).not.toHaveBeenCalled()
    expect(document.documentElement.classList.contains('light')).toBe(true)
    expect(document.documentElement.classList.contains('dark')).toBe(false)
  })
})
