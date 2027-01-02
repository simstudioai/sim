import type { BrowserTheme } from '@sim/browser-protocol'
import {
  TERMINAL_DARK_THEME,
  TERMINAL_LIGHT_THEME,
  type TerminalThemePalette,
} from '@sim/desktop-bridge'

/**
 * Sim's raw next-themes preference as the browser expects it. `system` stays
 * dynamic so embedded pages keep following the OS while Sim does.
 */
export function browserThemeFor(appTheme: string): BrowserTheme {
  return appTheme === 'light' || appTheme === 'dark' ? appTheme : 'system'
}

/** The terminal's look: its palette and the typeface its cells are measured in. */
interface TerminalAppearance {
  palette: TerminalThemePalette
  fontFamily: string
}

const TERMINAL_FALLBACK_FONT = 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace'

/** Each theme's appearance, read once: every open terminal renders with it. */
const appearanceByTheme = new Map<'light' | 'dark', TerminalAppearance>()

/**
 * The terminal's look for Sim's resolved appearance; light until next-themes resolves.
 *
 * The 16 ANSI colours stay fixed, since programs pick them by number. The
 * surface, ink, cursor, selection and typeface come from the app's tokens, so
 * the terminal reads as part of the panel around it. Tokens are read from a
 * probe carrying the theme's own class rather than from the page: next-themes
 * swaps the page's class after this renders, so the page would still answer
 * with the previous theme. The result is kept per theme once the tokens have loaded.
 */
export function terminalAppearanceFor(resolvedTheme: string | undefined): TerminalAppearance {
  const theme = resolvedTheme === 'dark' ? 'dark' : 'light'
  const palette = theme === 'dark' ? TERMINAL_DARK_THEME : TERMINAL_LIGHT_THEME
  if (typeof document === 'undefined') return { palette, fontFamily: TERMINAL_FALLBACK_FONT }
  const cached = appearanceByTheme.get(theme)
  if (cached) return cached

  const probe = document.createElement('div')
  probe.className = theme
  probe.hidden = true
  document.body.appendChild(probe)
  const style = getComputedStyle(probe)
  const token = (name: string, fallback: string) => style.getPropertyValue(name).trim() || fallback
  const foreground = token('--text-primary', palette.foreground)
  const appearance = {
    palette: {
      ...palette,
      background: token('--bg', palette.background),
      foreground,
      cursor: foreground,
      selectionBackground: token('--selection-bg', palette.selectionBackground),
    },
    fontFamily: token('--font-mono', TERMINAL_FALLBACK_FONT),
  }
  const tokensLoaded = style.getPropertyValue('--bg').trim() !== ''
  probe.remove()
  if (tokensLoaded) appearanceByTheme.set(theme, appearance)
  return appearance
}
