import { useCallback, useEffect, useRef, useState } from 'react'
import { type PanelResizerKey, stepPanelSize } from '@sim/emcn'
import { useShallow } from 'zustand/react/shallow'
import { EDITOR_CONNECTIONS_HEIGHT } from '@/stores/constants'
import { usePanelEditorStore } from '@/stores/panel'

const { MIN: MIN_CONNECTIONS_HEIGHT, MAX: MAX_CONNECTIONS_HEIGHT } = EDITOR_CONNECTIONS_HEIGHT

/**
 * Props for the useConnectionsResize hook
 */
interface UseConnectionsResizeProps {
  /** Reference to the subblocks section to calculate available space */
  subBlocksRef: React.RefObject<HTMLDivElement | null>
}

/**
 * Custom hook to handle connections section resize functionality.
 * Manages the resizing of the connections section within the editor view.
 *
 * @param props - Configuration object containing section refs
 * @param props.subBlocksRef - Reference to the subblocks section for boundary calculations
 * @returns The handle's mouse-down and arrow-key handlers, and whether a drag is live
 */
export function useConnectionsResize({ subBlocksRef }: UseConnectionsResizeProps) {
  const { connectionsHeight, setConnectionsHeight } = usePanelEditorStore(
    useShallow((state) => ({
      connectionsHeight: state.connectionsHeight,
      setConnectionsHeight: state.setConnectionsHeight,
    }))
  )

  const [isResizing, setIsResizing] = useState(false)
  const startYRef = useRef<number>(0)
  const startHeightRef = useRef<number>(0)
  const maxHeightRef = useRef<number>(MAX_CONNECTIONS_HEIGHT)

  /**
   * Handles mouse down event on the resize handle to initiate resizing
   *
   * @param e - The React mouse event from the resize handle
   */
  const handleMouseDown = useCallback(
    (e: React.MouseEvent) => {
      setIsResizing(true)
      startYRef.current = e.clientY
      startHeightRef.current = connectionsHeight
      // Freeze max height for current resize session to prevent jitter
      maxHeightRef.current = MAX_CONNECTIONS_HEIGHT
    },
    [connectionsHeight]
  )

  /**
   * Sets up resize event listeners and body styles during resize operations
   */
  useEffect(() => {
    if (!isResizing || !subBlocksRef.current) return

    const handleMouseMove = (e: MouseEvent) => {
      const deltaY = startYRef.current - e.clientY // Inverted because we're resizing from bottom up
      let newHeight = startHeightRef.current + deltaY

      // Clamp height between fixed min and max for stable behavior
      newHeight = Math.max(MIN_CONNECTIONS_HEIGHT, Math.min(maxHeightRef.current, newHeight))
      setConnectionsHeight(newHeight)
    }

    const handleMouseUp = () => {
      setIsResizing(false)
    }

    document.addEventListener('mousemove', handleMouseMove)
    document.addEventListener('mouseup', handleMouseUp)
    document.body.style.cursor = 'ns-resize'
    document.body.style.userSelect = 'none'

    return () => {
      document.removeEventListener('mousemove', handleMouseMove)
      document.removeEventListener('mouseup', handleMouseUp)
      document.body.style.cursor = ''
      document.body.style.userSelect = ''
    }
  }, [isResizing, subBlocksRef, setConnectionsHeight])

  /** The handle sits on the section's top edge, so moving it up makes the section taller. */
  const handleStep = useCallback(
    (key: PanelResizerKey) => {
      setConnectionsHeight(
        stepPanelSize(key, usePanelEditorStore.getState().connectionsHeight, {
          min: MIN_CONNECTIONS_HEIGHT,
          max: MAX_CONNECTIONS_HEIGHT,
          grows: 'up',
        })
      )
    },
    [setConnectionsHeight]
  )

  return {
    handleMouseDown,
    handleStep,
    isResizing,
  }
}
