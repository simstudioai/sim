import { useCallback, useEffect, useState } from 'react'
import { type DetailsPanelResize, type PanelResizerKey, stepPanelSize } from '@sim/emcn'
import { useHydrated } from '@/hooks/use-hydrated'
import { useLogDetailsUIStore } from '@/stores/logs/store'
import {
  DEFAULT_LOG_DETAILS_WIDTH,
  MAX_LOG_DETAILS_WIDTH_RATIO,
  MIN_LOG_DETAILS_WIDTH,
} from '@/stores/logs/utils'

const MAX_VW = `${MAX_LOG_DETAILS_WIDTH_RATIO * 100}vw`

/**
 * Width and resize for a `DetailsPanel`. Every details panel (logs, and the
 * table's column, workflow, enrichment and run-details panels) shares one persisted width.
 * @returns The clamped CSS width and the panel's `resize` handle, minus its label.
 */
export function useDetailsPanelResize() {
  const panelWidth = useLogDetailsUIStore((state) => state.panelWidth)
  const setPanelWidth = useLogDetailsUIStore((state) => state.setPanelWidth)
  const [isResizing, setIsResizing] = useState(false)

  const handlePointerDown = useCallback((e: React.PointerEvent) => {
    if (e.button !== 0) return
    e.preventDefault()
    setIsResizing(true)
  }, [])

  /** Defaults until hydrated: the server has neither the persisted width nor the viewport. */
  const hydrated = useHydrated()
  const max = hydrated ? window.innerWidth * MAX_LOG_DETAILS_WIDTH_RATIO : DEFAULT_LOG_DETAILS_WIDTH
  const min = Math.min(MIN_LOG_DETAILS_WIDTH, max)

  /** The handle sits on the panel's left edge, so moving it left widens the panel. */
  const handleStep = useCallback(
    (key: PanelResizerKey) => {
      const current = useLogDetailsUIStore.getState().panelWidth
      setPanelWidth(stepPanelSize(key, current, { min, max, grows: 'left' }))
    },
    [setPanelWidth, min, max]
  )

  useEffect(() => {
    if (!isResizing) return

    const handlePointerMove = (e: PointerEvent) => {
      setPanelWidth(window.innerWidth - e.clientX)
    }

    const handlePointerUp = () => {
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
  }, [isResizing, setPanelWidth])

  const resize: Omit<DetailsPanelResize, 'label'> = {
    value: hydrated ? Math.max(min, Math.min(panelWidth, max)) : DEFAULT_LOG_DETAILS_WIDTH,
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
