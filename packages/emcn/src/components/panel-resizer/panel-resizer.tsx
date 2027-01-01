'use client'

import { forwardRef, type HTMLAttributes, type KeyboardEvent } from 'react'
import { cn } from '../../lib/cn'
import { focusRingClass } from '../chip/chrome'

/**
 * What a key asks of a focused resizer: move the divider (left or right on a vertical handle, up
 * or down on a horizontal one), or jump to a bound.
 */
export type PanelResizerKey = 'left' | 'right' | 'up' | 'down' | 'min' | 'max'

/** Which way the divider runs: `vertical` sizes panes side by side, `horizontal` stacked ones. */
type PanelResizerOrientation = 'vertical' | 'horizontal'

/** How far one arrow press moves a divider. */
const PANEL_RESIZER_STEP_PX = 32

/**
 * Reads a plain key press: arrows along the handle's axis are the visual direction the divider
 * moves in, Home and End the controlled pane's minimum and maximum size. Null for modified or
 * IME-composing presses, arrows across the axis, and every other key.
 */
function readPanelResizerKey(
  event: KeyboardEvent,
  orientation: PanelResizerOrientation
): PanelResizerKey | null {
  if (
    event.altKey ||
    event.ctrlKey ||
    event.metaKey ||
    event.shiftKey ||
    event.nativeEvent.isComposing ||
    event.keyCode === 229
  ) {
    return null
  }
  const horizontal = orientation === 'horizontal'
  switch (event.key) {
    case 'ArrowLeft':
      return horizontal ? null : 'left'
    case 'ArrowRight':
      return horizontal ? null : 'right'
    case 'ArrowUp':
      return horizontal ? 'up' : null
    case 'ArrowDown':
      return horizontal ? 'down' : null
    case 'Home':
      return 'min'
    case 'End':
      return 'max'
    default:
      return null
  }
}

/**
 * The size a key asks for: Home and End jump to `min` and `max`, the arrow toward `grows` adds a
 * step and the opposite arrow removes one, clamped to the bounds.
 *
 * @example
 * onStep={(key) => setHeight(stepPanelSize(key, height, { min: 30, max: 300, grows: 'up' }))}
 */
export function stepPanelSize(
  key: PanelResizerKey,
  current: number,
  { min, max, grows }: { min: number; max: number; grows: PanelResizerKey }
): number {
  if (key === 'min') return min
  if (key === 'max') return max
  const next = current + (key === grows ? PANEL_RESIZER_STEP_PX : -PANEL_RESIZER_STEP_PX)
  return Math.min(max, Math.max(min, next))
}

export interface PanelResizerProps extends Omit<
  HTMLAttributes<HTMLDivElement>,
  'role' | 'tabIndex' | 'aria-orientation' | 'onKeyDown' | 'aria-valuenow' | 'onMouseDown'
> {
  /** Names the pane it sizes: `Resize log details panel`. */
  'aria-label': string
  /**
   * The controlled pane's size now, reported as `aria-valuenow` (pair it with `aria-valuemin` and
   * `aria-valuemax`). Omit it only when the caller writes the `aria-value*` attributes itself,
   * as a resize that runs outside React does.
   */
  value?: number
  /** A key press on the focused handle; the caller moves the divider and keeps its bounds. */
  onStep: (key: PanelResizerKey, event: KeyboardEvent<HTMLDivElement>) => void
  /**
   * `vertical` (default) divides panes side by side and steps with Left/Right; `horizontal`
   * divides stacked panes and steps with Up/Down.
   */
  orientation?: PanelResizerOrientation
}

/**
 * The one resize handle between two panes: a `separator` that takes focus, moves with the arrow
 * keys along its axis and Home/End (`onStep`, sized with {@link stepPanelSize}), reports its
 * value, and starts a drag from the caller's `onPointerDown` (mouse, touch and pen alike; track the
 * drag with `pointermove`, `pointerup` and `pointercancel`). Position and hit area come from
 * `className`.
 *
 * @example
 * <PanelResizer aria-label='Resize log details panel' value={width} aria-valuemin={320}
 *   aria-valuemax={960} onStep={stepWidth} onPointerDown={startDrag} className='absolute inset-y-0 w-2' />
 */
export const PanelResizer = forwardRef<HTMLDivElement, PanelResizerProps>(
  ({ value, onStep, orientation = 'vertical', className, ...props }, ref) => (
    <div
      ref={ref}
      role='separator'
      tabIndex={0}
      aria-orientation={orientation}
      aria-valuenow={value === undefined ? undefined : Math.round(value)}
      className={cn(
        orientation === 'vertical' ? 'cursor-ew-resize' : 'cursor-ns-resize',
        'touch-none',
        focusRingClass,
        className
      )}
      onKeyDown={(event) => {
        const key = readPanelResizerKey(event, orientation)
        if (!key) return
        event.preventDefault()
        event.stopPropagation()
        onStep(key, event)
      }}
      {...props}
    />
  )
)

PanelResizer.displayName = 'PanelResizer'
