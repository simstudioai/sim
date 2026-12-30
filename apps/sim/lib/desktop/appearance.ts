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

/** The terminal palette for Sim's resolved appearance; light until next-themes resolves. */
export function terminalPaletteFor(resolvedTheme: string | undefined): TerminalThemePalette {
  return resolvedTheme === 'dark' ? TERMINAL_DARK_THEME : TERMINAL_LIGHT_THEME
}
