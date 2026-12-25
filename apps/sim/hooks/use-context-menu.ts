import { useCallback, useEffect, useRef, useState } from 'react'
import { getContextMenuPosition } from '@/lib/core/utils/context-menu'

interface UseContextMenuProps {
  /**
   * Callback when context menu should open
   */
  onContextMenu?: (e: React.MouseEvent) => void
}

interface ContextMenuPosition {
  x: number
  y: number
}

/**
 * Hook for managing context menu (right-click) state and positioning.
 *
 * Handles:
 * - Right-click event prevention and positioning
 * - Menu open/close state
 * - Click-outside detection to close menu
 *
 * @param props - Hook configuration
 * @returns Context menu state and handlers
 */
export function useContextMenu({ onContextMenu }: UseContextMenuProps = {}) {
  const [isOpen, setIsOpen] = useState(false)
  const [position, setPosition] = useState<ContextMenuPosition>({ x: 0, y: 0 })
  const menuRef = useRef<HTMLDivElement>(null)
  const dismissPreventedRef = useRef(false)

  const openMenuAt = useCallback((nextPosition: ContextMenuPosition) => {
    setPosition(nextPosition)
    setIsOpen(true)
  }, [])

  const handleContextMenu = useCallback(
    (e: React.MouseEvent) => {
      e.preventDefault()
      e.stopPropagation()

      openMenuAt(getContextMenuPosition(e))

      onContextMenu?.(e)
    },
    [onContextMenu, openMenuAt]
  )

  /**
   * Opens the menu from the keyboard (the context-menu key or Shift+F10), under the element that
   * holds the handler. Browsers that fire `contextmenu` for these keys reach `handleContextMenu`
   * too; this covers the ones that don't, such as Safari.
   */
  const handleContextMenuKey = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.key !== 'ContextMenu' && !(e.shiftKey && e.key === 'F10')) return
      e.preventDefault()
      e.stopPropagation()
      openMenuAt(getContextMenuPosition(e))
    },
    [openMenuAt]
  )

  const closeMenu = useCallback(() => {
    setIsOpen(false)
  }, [])

  const preventDismiss = useCallback(() => {
    dismissPreventedRef.current = true
  }, [])

  /**
   * Handle clicks outside the menu to close it
   */
  useEffect(() => {
    if (!isOpen) return

    const handleClickOutside = (e: MouseEvent) => {
      if (dismissPreventedRef.current) {
        dismissPreventedRef.current = false
        return
      }
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        closeMenu()
      }
    }

    const timeoutId = setTimeout(() => {
      document.addEventListener('click', handleClickOutside)
    }, 0)

    return () => {
      clearTimeout(timeoutId)
      document.removeEventListener('click', handleClickOutside)
    }
  }, [isOpen, closeMenu])

  return {
    isOpen,
    position,
    menuRef,
    handleContextMenu,
    handleContextMenuKey,
    openMenuAt,
    closeMenu,
    preventDismiss,
  }
}
