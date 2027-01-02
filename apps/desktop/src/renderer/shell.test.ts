/** @vitest-environment jsdom */
import { describe, expect, it, vi } from 'vitest'
import { initializeShellPage } from '@/renderer/shell'
import type { ShellTheme, ShellThemeApi } from '@/shared/shell'

describe('shell appearance bootstrap', () => {
  it("applies Sim's dark theme on a light system before the page renders, then follows changes", () => {
    let update!: (theme: ShellTheme) => void
    const api: ShellThemeApi = {
      get: () => 'dark',
      onChange: (callback) => {
        update = callback
        return () => {}
      },
    }
    vi.stubGlobal('simShellTheme', api)
    vi.stubGlobal(
      'matchMedia',
      vi.fn(() => ({ matches: false, addEventListener: vi.fn() }))
    )
    initializeShellPage()
    expect(document.documentElement.className).toBe('dark')
    expect(document.documentElement.style.colorScheme).toBe('dark')
    update('light')
    expect(document.documentElement.className).toBe('light')
    expect(document.documentElement.style.colorScheme).toBe('light')
  })
})
