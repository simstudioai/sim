import type { DesktopServerChangeResult, DesktopServerConfiguration } from '@sim/desktop-bridge'

export type ShellTheme = 'dark' | 'light'

export interface ShellThemeApi {
  /** Read synchronously, so a page applies Sim's theme before its first paint. */
  get(): ShellTheme | undefined
  onChange(callback: (theme: ShellTheme | undefined) => void): () => void
}

export interface ShellDialogConfiguration {
  title: string
  text: string
  buttons: string[]
  defaultId: number
  cancelId: number
  primaryVariant: 'primary' | 'destructive'
  /** The button that leaves the dialog open, and what it then says. */
  staysOpen?: { button: number; pressedLabel: string }
}

/** Narrow bridge for bundled dialogs and server settings, isolated from app and browser sessions. */
export interface ShellWindowApi {
  resizeContent(height: number): void
  getDialogConfiguration(): Promise<ShellDialogConfiguration>
  respond(response: number): void
  server: {
    getConfiguration(): Promise<DesktopServerConfiguration>
    setOrigin(origin: string): Promise<DesktopServerChangeResult>
  }
}

/**
 * Room a floating card keeps around itself, inside its transparent macOS window, for the app's
 * overlay shadow (`--shadow-overlay`: 0 10px 30px) in place of the square one macOS would draw.
 */
export const CARD_SHADOW_ROOM = { side: 30, top: 20, bottom: 40 } as const

/** What a page drawn as a floating card needs from its window. */
export interface CardWindowApi {
  /** Whether the window is transparent, leaving the card to draw its own shadow. */
  drawsShadow: boolean
  /** Whether the pointer is over the card: clicks in the room around it fall through. */
  pointerOverCard(over: boolean): void
}
