import { type KeyboardEvent, type RefObject, useCallback } from 'react'

interface UseFloatLayoutProps {
  ref: RefObject<HTMLDivElement | null>
  onPositionChange: (position: { x: number; y: number }) => void
  onDimensionsChange?: (dimensions: { width: number; height: number }) => void
}

/**
 * Chrome shared by the canvas's floating panels (chat, variables, search and replace).
 * `fixed` is what {@link useFloatLayout} reads to tell the floating layout from the
 * compact one, so a panel's `max-md:` overrides must switch `position` away from it.
 */
export const FLOATING_PANEL_CLASS =
  'fixed z-[var(--z-dropdown)] flex flex-col overflow-hidden rounded-xl border border-[var(--border-control)] bg-[var(--surface-1)] px-2.5 pt-0.5 pb-2'

/** Below the desktop breakpoint, presents a floating panel as a full-screen sheet. */
export const FLOATING_PANEL_SHEET_CLASS =
  'max-md:absolute max-md:inset-0! max-md:size-auto! max-md:cursor-default! max-md:rounded-none max-md:border-0 max-md:pb-[max(8px,env(safe-area-inset-bottom))]'

/**
 * A floating panel's `onKeyDown`: Escape closes it. Skips an Escape that something inside
 * already handled (a menu, a dropdown, a field reverting its edit), and one that reaches the
 * panel through React from a portaled menu, which only closes that menu.
 */
export function closeFloatingPanelOnEscape(event: KeyboardEvent<HTMLElement>, close: () => void) {
  if (event.key !== 'Escape' || event.defaultPrevented) return
  if (!event.currentTarget.contains(event.target as Node)) return
  event.preventDefault()
  close()
}

/** Preserves desktop geometry while CSS presents the panel as a compact overlay. */
export function useFloatLayout({ ref, onPositionChange, onDimensionsChange }: UseFloatLayoutProps) {
  const isFloatingLayout = useCallback(() => {
    const element = ref.current
    return element !== null && getComputedStyle(element).position === 'fixed'
  }, [ref])

  const updatePosition = useCallback(
    (position: { x: number; y: number }) => {
      if (isFloatingLayout()) onPositionChange(position)
    },
    [isFloatingLayout, onPositionChange]
  )

  const updateDimensions = useCallback(
    (dimensions: { width: number; height: number }) => {
      if (isFloatingLayout()) onDimensionsChange?.(dimensions)
    },
    [isFloatingLayout, onDimensionsChange]
  )

  return { isFloatingLayout, updatePosition, updateDimensions }
}

/**
 * Whether a press on a floating panel starts on one of its controls (a button, link, field or
 * picker) rather than its chrome, so the drag and edge-resize handlers leave it alone.
 */
export function pressStartsOnControl(event: React.PointerEvent): boolean {
  return (
    event.target instanceof Element &&
    event.target.closest(
      'button, a, input, textarea, select, label, [contenteditable="true"], [role="button"], [role="combobox"], [role="tab"], [role="menuitem"]'
    ) !== null
  )
}
