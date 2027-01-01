import { type PointerEvent, useRef } from 'react'
import { cn } from '@sim/emcn'
import { ChevronsUpDown } from '@sim/emcn/icons'

interface TextareaResizeGripProps {
  /** The field's height in px when a drag starts. */
  getStartHeight: () => number
  /** The smallest height a drag can reach, in px. */
  minHeight: number
  /** Called on every move of the drag with the new height, clamped to `minHeight`. */
  onResize: (height: number) => void
  /** Called once when the drag ends: released, cancelled, or capture lost. */
  onResizeEnd?: () => void
  className?: string
}

/**
 * The drag grip in a sub-block textarea's bottom-right corner. Drags with a mouse, pen or
 * finger: the pointer is captured to the grip so the drag tracks outside it, and a coarse
 * pointer gets a 44px hit area around the 16px grip.
 */
export function TextareaResizeGrip({
  getStartHeight,
  minHeight,
  onResize,
  onResizeEnd,
  className,
}: TextareaResizeGripProps) {
  const dragRef = useRef<{ pointerId: number; startY: number; startHeight: number } | null>(null)

  const endDrag = (e: PointerEvent<HTMLDivElement>) => {
    if (dragRef.current?.pointerId !== e.pointerId) return
    dragRef.current = null
    onResizeEnd?.()
  }

  return (
    <div
      role='separator'
      aria-orientation='horizontal'
      className={cn(
        "absolute right-1 bottom-1 flex size-4 cursor-ns-resize touch-none items-center justify-center rounded-sm border border-[var(--border)] bg-[var(--surface-5)] pointer-coarse:after:absolute pointer-coarse:after:top-1/2 pointer-coarse:after:left-1/2 pointer-coarse:after:size-11 pointer-coarse:after:-translate-x-1/2 pointer-coarse:after:-translate-y-1/2 pointer-coarse:after:content-['']",
        className
      )}
      onPointerDown={(e) => {
        if (e.button !== 0) return
        e.preventDefault()
        e.stopPropagation()
        e.currentTarget.setPointerCapture(e.pointerId)
        dragRef.current = {
          pointerId: e.pointerId,
          startY: e.clientY,
          startHeight: getStartHeight(),
        }
      }}
      onPointerMove={(e) => {
        const drag = dragRef.current
        if (drag?.pointerId !== e.pointerId) return
        onResize(Math.max(minHeight, drag.startHeight + e.clientY - drag.startY))
      }}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      onLostPointerCapture={endDrag}
      // A compatibility mousedown, where a browser still fires one, would blur the textarea.
      onMouseDown={(e) => {
        e.preventDefault()
        e.stopPropagation()
      }}
      onDragStart={(e) => e.preventDefault()}
    >
      <ChevronsUpDown className='size-3 text-[var(--text-muted)]' />
    </div>
  )
}
