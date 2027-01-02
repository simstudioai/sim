import { useCallback, useEffect, useRef, useState } from 'react'
import { type PanelResizerKey, stepPanelSize } from '@sim/emcn'
import { EDITOR_CONNECTIONS_HEIGHT } from '@/stores/constants'

const { MIN: MIN_CONNECTIONS_HEIGHT, MAX: MAX_CONNECTIONS_HEIGHT } = EDITOR_CONNECTIONS_HEIGHT

function clampConnectionsHeight(height: number): number {
  return Math.max(MIN_CONNECTIONS_HEIGHT, Math.min(MAX_CONNECTIONS_HEIGHT, height))
}

/**
 * Drag and keyboard resizing for a block editor's Connections section, whose handle sits on the
 * section's top edge: moving it up makes the section taller. The caller owns the height, so the
 * live editor keeps it in its store and the preview in local state.
 *
 * @returns The handle's pointer-down and arrow-key handlers, and whether a drag is live
 */
export function useConnectionsResize(height: number, setHeight: (height: number) => void) {
  const [isResizing, setIsResizing] = useState(false)
  const teardownRef = useRef<(() => void) | null>(null)

  const handlePointerDown = useCallback(
    (e: React.PointerEvent<HTMLElement>) => {
      if (e.button !== 0 || teardownRef.current) return
      const handle = e.currentTarget
      const { pointerId, clientY: startY } = e
      const startHeight = height

      const onPointerMove = (ev: PointerEvent) => {
        if (ev.pointerId !== pointerId) return
        setHeight(clampConnectionsHeight(startHeight + startY - ev.clientY))
      }
      const endDrag = () => {
        if (handle.hasPointerCapture?.(pointerId)) handle.releasePointerCapture(pointerId)
        document.removeEventListener('pointermove', onPointerMove)
        document.removeEventListener('pointerup', onPointerEnd)
        document.removeEventListener('pointercancel', onPointerEnd)
        window.removeEventListener('blur', endDrag)
        document.body.style.cursor = ''
        document.body.style.userSelect = ''
        teardownRef.current = null
        setIsResizing(false)
      }
      function onPointerEnd(ev: PointerEvent) {
        if (ev.pointerId === pointerId) endDrag()
      }

      handle.setPointerCapture?.(pointerId)
      document.addEventListener('pointermove', onPointerMove)
      document.addEventListener('pointerup', onPointerEnd)
      document.addEventListener('pointercancel', onPointerEnd)
      window.addEventListener('blur', endDrag)
      document.body.style.cursor = 'ns-resize'
      document.body.style.userSelect = 'none'
      teardownRef.current = endDrag
      setIsResizing(true)
    },
    [height, setHeight]
  )

  useEffect(() => () => teardownRef.current?.(), [])

  const handleStep = useCallback(
    (key: PanelResizerKey) => {
      setHeight(
        stepPanelSize(key, height, {
          min: MIN_CONNECTIONS_HEIGHT,
          max: MAX_CONNECTIONS_HEIGHT,
          grows: 'up',
        })
      )
    },
    [height, setHeight]
  )

  return { handlePointerDown, handleStep, isResizing }
}
