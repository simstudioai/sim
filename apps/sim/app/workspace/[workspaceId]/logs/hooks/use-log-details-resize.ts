import { useCallback, useEffect, useState } from 'react'
import type { DetailsPanelResize, PanelResizerKey } from '@sim/emcn'
import { useLogDetailsUIStore } from '@/stores/logs/store'
import { MAX_LOG_DETAILS_WIDTH_RATIO, MIN_LOG_DETAILS_WIDTH } from '@/stores/logs/utils'

const MAX_VW = `${MAX_LOG_DETAILS_WIDTH_RATIO * 100}vw`

/** How far one arrow press moves the panel's edge. */
const KEYBOARD_STEP_PX = 32

/**
 * Width and resize for a `DetailsPanel`. Every details panel (logs, and the
 * table's column, workflow, enrichment and run-details panels) shares one persisted width.
 * @returns The clamped CSS width and the panel's `resize` handle, minus its label.
 */
export function useLogDetailsResize() {
  const panelWidth = useLogDetailsUIStore((state) => state.panelWidth)
  const setPanelWidth = useLogDetailsUIStore((state) => state.setPanelWidth)
  const setIsResizing = useLogDetailsUIStore((state) => state.setIsResizing)
  const [isResizing, setLocalIsResizing] = useState(false)

  const handlePointerDown = useCallback(
    (e: React.PointerEvent) => {
      if (e.button !== 0) return
      e.preventDefault()
      setLocalIsResizing(true)
      setIsResizing(true)
    },
    [setIsResizing]
  )

  /** The handle sits on the panel's left edge, so moving it left widens the panel. */
  const handleStep = useCallback(
    (key: PanelResizerKey) => {
      const max = window.innerWidth * MAX_LOG_DETAILS_WIDTH_RATIO
      if (key === 'min') setPanelWidth(MIN_LOG_DETAILS_WIDTH)
      else if (key === 'max') setPanelWidth(max)
      else {
        const current = useLogDetailsUIStore.getState().panelWidth
        setPanelWidth(current + (key === 'left' ? KEYBOARD_STEP_PX : -KEYBOARD_STEP_PX))
      }
    },
    [setPanelWidth]
  )

  useEffect(() => {
    if (!isResizing) return

    const handlePointerMove = (e: PointerEvent) => {
      const newWidth = window.innerWidth - e.clientX
      setPanelWidth(newWidth)
    }

    const handlePointerUp = () => {
      setLocalIsResizing(false)
      setIsResizing(false)
    }

    document.addEventListener('pointermove', handlePointerMove)
    document.addEventListener('pointerup', handlePointerUp)
    document.addEventListener('pointercancel', handlePointerUp)
    document.body.style.cursor = 'ew-resize'
    document.body.style.userSelect = 'none'

    return () => {
      document.removeEventListener('pointermove', handlePointerMove)
      document.removeEventListener('pointerup', handlePointerUp)
      document.removeEventListener('pointercancel', handlePointerUp)
      document.body.style.cursor = ''
      document.body.style.userSelect = ''
    }
  }, [isResizing, setPanelWidth, setIsResizing])

  const max =
    typeof window === 'undefined' ? panelWidth : window.innerWidth * MAX_LOG_DETAILS_WIDTH_RATIO
  const min = Math.min(MIN_LOG_DETAILS_WIDTH, max)
  const resize: Omit<DetailsPanelResize, 'label'> = {
    value: Math.max(min, Math.min(panelWidth, max)),
    min,
    max,
    onStep: handleStep,
    onPointerDown: handlePointerDown,
  }

  return {
    width: `clamp(min(${MIN_LOG_DETAILS_WIDTH}px, ${MAX_VW}), ${panelWidth}px, ${MAX_VW})`,
    resize,
  }
}
