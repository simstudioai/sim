'use client'

import type React from 'react'
import { useCallback, useEffect } from 'react'
import { matchesShortcut } from '@/lib/core/utils/keyboard'
import { hasPrimaryModifier } from '@/lib/core/utils/platform'

/** Focuses a find bar's input with its term selected, once an open has painted the bar. */
export function focusFindInput(inputRef: React.RefObject<HTMLInputElement | null>) {
  requestAnimationFrame(() => {
    inputRef.current?.focus()
    inputRef.current?.select()
  })
}

interface UseFindShortcutOptions {
  /**
   * Whether this surface owns Cmd/Ctrl+F. Full-page owners must be mutually exclusive;
   * scoped owners arbitrate through containment and descendant event handling.
   */
  enabled: boolean
  /** The find bar's input, focused and selected once the bar opens. A surface whose find focuses itself has none. */
  inputRef?: React.RefObject<HTMLInputElement | null>
  /** Limits a split-pane surface to shortcuts originating inside it. */
  containerRef?: React.RefObject<HTMLElement | null>
  /**
   * What a full-page surface searches. A press is left alone while it is hidden, collapsed or inert,
   * or while focus is in a field outside it, such as a chat composer or a rename box.
   */
  surfaceRef?: React.RefObject<HTMLElement | null>
  onOpen: () => void
}

function isField(target: EventTarget | null): target is HTMLElement {
  return (
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement ||
    (target instanceof HTMLElement && target.isContentEditable)
  )
}

/**
 * Whether a surface is on screen. A collapsed side panel squeezes its content to zero width and
 * marks it `inert` instead of hiding it, so visibility alone would still claim the press.
 */
function isOnScreen(surface: HTMLElement): boolean {
  if (surface.checkVisibility?.() === false || surface.closest('[inert]')) return false
  const { width, height } = surface.getBoundingClientRect()
  return width > 0 && height > 0
}

/**
 * Binds Cmd/Ctrl+F to open a find bar, overriding the browser's own find.
 *
 * Full-page surfaces listen on the document so an opened file responds before being focused.
 * Scoped surfaces call the returned key handler from their own (a React `onKeyDown` or a native
 * listener), so descendant controls can consume the press first.
 * A press another surface already consumed is left alone (`defaultPrevented`), and any chord with a
 * further modifier falls through to the browser, so Cmd+Shift+F and Cmd+Alt+F keep their meanings.
 */
export function useFindShortcut({
  enabled,
  inputRef,
  containerRef,
  surfaceRef,
  onOpen,
}: UseFindShortcutOptions): (event: KeyboardEvent | React.KeyboardEvent<HTMLElement>) => void {
  const handleFindShortcut = useCallback(
    (event: KeyboardEvent | React.KeyboardEvent<HTMLElement>) => {
      if (!enabled) return
      if (
        containerRef &&
        (!(event.target instanceof Node) || !containerRef.current?.contains(event.target))
      )
        return
      // Ctrl+F on macOS moves the caret forward in a text field; only ⌘F finds there.
      if (!hasPrimaryModifier(event) || !matchesShortcut(event, 'f')) return
      if (event.defaultPrevented) return
      const surface = surfaceRef?.current
      if (surface) {
        if (!isOnScreen(surface)) return
        if (
          isField(event.target) &&
          event.target !== inputRef?.current &&
          !surface.contains(event.target)
        )
          return
      }
      event.preventDefault()
      onOpen()
      if (inputRef) focusFindInput(inputRef)
    },
    [enabled, inputRef, containerRef, surfaceRef, onOpen]
  )
  useEffect(() => {
    if (!enabled || containerRef) return
    document.addEventListener('keydown', handleFindShortcut)
    return () => document.removeEventListener('keydown', handleFindShortcut)
  }, [enabled, containerRef, handleFindShortcut])
  return handleFindShortcut
}
