import { type RefObject, useCallback } from 'react'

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
