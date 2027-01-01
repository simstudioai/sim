import type { KeyboardEvent as ReactKeyboardEvent } from 'react'
import { hasPrimaryModifier } from '@/lib/core/utils/platform'

/**
 * Whether a key event is the primary-modifier shortcut for `key` (`⌘` on macOS, `Ctrl`
 * elsewhere), with exactly the Shift and Alt state `options` asks for.
 *
 * The key matches as {@link matchesKey} does, so `⌘⇧Z` (which reports `Z`) matches `'z'`
 * with `shift: true`, and `⌘Я` on a Cyrillic layout matches `'z'`.
 */
export function matchesShortcut(
  event: KeyboardEvent | ReactKeyboardEvent,
  key: string,
  options: { shift?: boolean; alt?: boolean } = {}
): boolean {
  return (
    hasPrimaryModifier(event) &&
    event.shiftKey === (options.shift ?? false) &&
    event.altKey === (options.alt ?? false) &&
    matchesKey(event, key)
  )
}

/**
 * Whether a key event is for `key`, ignoring modifiers. Letters match case-insensitively; when
 * the layout types no printable ASCII character for the key (Cyrillic, Greek, or macOS
 * Option+letter), the physical key (`event.code`) decides instead.
 */
export function matchesKey(event: KeyboardEvent | ReactKeyboardEvent, key: string): boolean {
  const wanted = key.toLowerCase()
  if (/^[\x21-\x7e]$/.test(event.key)) return event.key.toLowerCase() === wanted
  if (/^[a-z]$/.test(wanted)) return event.code === `Key${wanted.toUpperCase()}`
  if (/^[0-9]$/.test(wanted)) return event.code === `Digit${wanted}`
  return event.key.toLowerCase() === wanted
}
