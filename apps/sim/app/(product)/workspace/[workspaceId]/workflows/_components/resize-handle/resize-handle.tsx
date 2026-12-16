import type { KeyboardEvent, PointerEvent, RefObject } from 'react'
import styles from '@/app/(product)/workspace/[workspaceId]/workflows/_components/resize-handle/resize-handle.module.css'

/** How far one arrow key moves the edge, and how far with Shift held. */
const KEY_STEP = 16
const KEY_STEP_LARGE = 64

interface ResizeHandleProps {
  /** The edge the handle straddles: a side panel's leading edge, or a docked surface's top. */
  edge: 'inline-start' | 'block-start'
  label: string
  /** The surface being resized. Its far edge stays put while this one moves. */
  target: RefObject<HTMLElement | null>
  /** The size as committed, for assistive technology. */
  value: number
  /** Keeps a size within the surface's bounds; drags and key presses both pass through it. */
  clamp: (size: number) => number
  /** Runs alongside each painted size mid-drag, for state that follows the size live. */
  onPreview?: (size: number) => void
  /** Commits a size once: on release, or on each key press. */
  onCommit: (size: number) => void
}

/**
 * The editor's resize handle for a docked surface: a separator straddling one edge without taking
 * layout space. A pointer drag paints the size straight onto the surface one frame at a time and
 * commits it once on release; arrow keys step it (Shift for larger steps), Home and End go to the
 * bounds.
 */
export function ResizeHandle({
  edge,
  label,
  target,
  value,
  clamp,
  onPreview,
  onCommit,
}: ResizeHandleProps) {
  const inline = edge === 'inline-start'
  const paint = (element: HTMLElement, size: number) => {
    element.style.setProperty(inline ? 'inline-size' : 'block-size', `${size}px`)
    onPreview?.(size)
  }

  const startDrag = (event: PointerEvent<HTMLDivElement>) => {
    const element = target.current
    if (!element) return
    event.preventDefault()
    const handle = event.currentTarget
    const pointerId = event.pointerId
    handle.setPointerCapture(pointerId)
    const bounds = element.getBoundingClientRect()
    let last: globalThis.PointerEvent | null = null
    let size: number | null = null
    let frame = 0
    const flush = () => {
      frame = 0
      if (!last) return
      size = clamp(inline ? bounds.right - last.clientX : bounds.bottom - last.clientY)
      paint(element, size)
    }
    const move = (moveEvent: globalThis.PointerEvent) => {
      if (moveEvent.pointerId !== pointerId) return
      last = moveEvent
      if (!frame) frame = requestAnimationFrame(flush)
    }
    const end = (endEvent: globalThis.PointerEvent) => {
      if (endEvent.pointerId !== pointerId) return
      if (frame) cancelAnimationFrame(frame)
      flush()
      handle.removeEventListener('pointermove', move)
      handle.removeEventListener('pointerup', end)
      handle.removeEventListener('pointercancel', end)
      if (size !== null) onCommit(size)
    }
    handle.addEventListener('pointermove', move)
    handle.addEventListener('pointerup', end)
    handle.addEventListener('pointercancel', end)
  }

  const step = (event: KeyboardEvent<HTMLDivElement>) => {
    const element = target.current
    if (!element) return
    const bounds = element.getBoundingClientRect()
    const current = inline ? bounds.width : bounds.height
    const distance = event.shiftKey ? KEY_STEP_LARGE : KEY_STEP
    let next: number
    if (event.key === (inline ? 'ArrowLeft' : 'ArrowUp')) next = current + distance
    else if (event.key === (inline ? 'ArrowRight' : 'ArrowDown')) next = current - distance
    else if (event.key === 'Home') next = 0
    else if (event.key === 'End') next = Number.POSITIVE_INFINITY
    else return
    event.preventDefault()
    const size = clamp(next)
    paint(element, size)
    onCommit(size)
  }

  return (
    <div
      className={styles.handle}
      data-edge={edge}
      role='separator'
      tabIndex={0}
      aria-orientation={inline ? 'vertical' : 'horizontal'}
      aria-label={label}
      aria-valuenow={Math.round(value)}
      onPointerDown={startDrag}
      onKeyDown={step}
    />
  )
}
