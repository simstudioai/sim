/**
 * Detects whether the current platform is macOS/iOS.
 * Returns false during SSR.
 */
export function isMacPlatform(): boolean {
  if (typeof window === 'undefined') return false
  return /Mac|iPhone|iPod|iPad/i.test(navigator.userAgent)
}

interface ShortcutModifiers {
  shift?: boolean
  alt?: boolean
  /** False for a shortcut without the primary modifier, such as Shift+L or Delete. */
  primary?: boolean
}

/**
 * Labels a primary-modifier shortcut: `⌘F` on macOS, `Ctrl+F` elsewhere, where
 * the desktop shell and browsers bind the same command to Control. Extra
 * modifiers follow each platform's order: `⌥⇧⌘F` on macOS, `Ctrl+Alt+Shift+F` elsewhere.
 * `Enter` renders as `↵` on macOS; `Delete` renders as `⌫` on macOS and `Del` elsewhere.
 */
export function formatShortcut(
  key: string,
  { shift = false, alt = false, primary = true }: ShortcutModifiers = {}
): string {
  if (isMacPlatform()) {
    const macKey = key === 'Enter' ? '↵' : key === 'Delete' ? '⌫' : key
    return `${alt ? '⌥' : ''}${shift ? '⇧' : ''}${primary ? '⌘' : ''}${macKey}`
  }
  return [primary && 'Ctrl', alt && 'Alt', shift && 'Shift', key === 'Delete' ? 'Del' : key]
    .filter(Boolean)
    .join('+')
}

/**
 * Whether a key event holds the primary shortcut modifier: Command on macOS, where Control
 * keys edit text (Ctrl+E ends the line), and Control elsewhere.
 */
export function hasPrimaryModifier(event: { metaKey: boolean; ctrlKey: boolean }): boolean {
  return isMacPlatform() ? event.metaKey : event.ctrlKey
}
