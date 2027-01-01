import { useCallback, useEffect, useRef } from 'react'
import { pressStartsOnControl } from '@/app/workspace/[workspaceId]/w/[workflowId]/hooks/float/use-float-layout'
import { constrainChatPosition } from '@/stores/chat/utils'

interface UseFloatDragProps {
  position: { x: number; y: number }
  width: number
  height: number
  onPositionChange: (position: { x: number; y: number }) => void
}

/**
 * Hook for handling drag functionality of floats.
 * Provides a pointer-down handler for the drag handle (mouse, touch and pen) and manages drag state
 */
export function useFloatDrag({ position, width, height, onPositionChange }: UseFloatDragProps) {
  const isDraggingRef = useRef(false)
  const dragStartRef = useRef({ x: 0, y: 0 })
  const initialPositionRef = useRef({ x: 0, y: 0 })

  /**
   * Handle pointer down on drag handle - start dragging
   */
  const handlePointerDown = useCallback(
    (e: React.PointerEvent) => {
      if (e.button !== 0 || pressStartsOnControl(e)) return

      e.preventDefault()
      e.stopPropagation()

      isDraggingRef.current = true
      dragStartRef.current = { x: e.clientX, y: e.clientY }
      initialPositionRef.current = { ...position }

      document.body.style.cursor = 'grabbing'
      document.body.style.userSelect = 'none'
    },
    [position]
  )

  /**
   * Handle pointer move - update position while dragging
   */
  const handlePointerMove = useCallback(
    (e: PointerEvent) => {
      if (!isDraggingRef.current) return

      const deltaX = e.clientX - dragStartRef.current.x
      const deltaY = e.clientY - dragStartRef.current.y

      const newPosition = {
        x: initialPositionRef.current.x + deltaX,
        y: initialPositionRef.current.y + deltaY,
      }

      const constrainedPosition = constrainChatPosition(newPosition, width, height)
      onPositionChange(constrainedPosition)
    },
    [onPositionChange, width, height]
  )
  const handlePointerMoveRef = useRef(handlePointerMove)
  handlePointerMoveRef.current = handlePointerMove

  /**
   * Handle pointer up or cancel - stop dragging
   */
  const handlePointerUp = useCallback(() => {
    if (!isDraggingRef.current) return

    isDraggingRef.current = false

    document.body.style.cursor = ''
    document.body.style.userSelect = ''
  }, [])
  const handlePointerUpRef = useRef(handlePointerUp)
  handlePointerUpRef.current = handlePointerUp

  /**
   * Set up global pointer event listeners
   */
  useEffect(() => {
    const handleGlobalPointerMove = (e: PointerEvent) => {
      handlePointerMoveRef.current(e)
    }
    const handleGlobalPointerUp = () => {
      handlePointerUpRef.current()
    }

    window.addEventListener('pointermove', handleGlobalPointerMove)
    window.addEventListener('pointerup', handleGlobalPointerUp)
    window.addEventListener('pointercancel', handleGlobalPointerUp)

    return () => {
      window.removeEventListener('pointermove', handleGlobalPointerMove)
      window.removeEventListener('pointerup', handleGlobalPointerUp)
      window.removeEventListener('pointercancel', handleGlobalPointerUp)
    }
  }, [])

  return {
    handlePointerDown,
  }
}
