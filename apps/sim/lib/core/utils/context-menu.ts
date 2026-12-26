import type { KeyboardEvent, MouseEvent } from 'react'
import type { MenuPosition } from '@sim/emcn'

/**
 * Where a context menu opens: at the pointer of a right-click, otherwise under the control that
 * opened it. A menu raised from a ⋯ (`aria-haspopup='menu'`) lines up with the ⋯'s right edge, as
 * a ⋯ that opens its own dropdown does; anything else opens under its left edge.
 */
export function getContextMenuPosition(event: MouseEvent | KeyboardEvent): MenuPosition {
  const menuButton =
    event.target instanceof Element ? event.target.closest('[aria-haspopup="menu"]') : null
  if (menuButton && event.currentTarget.contains(menuButton)) {
    const bounds = menuButton.getBoundingClientRect()
    return { x: bounds.right, y: bounds.bottom, align: 'end' }
  }
  if ('clientX' in event && (event.clientX !== 0 || event.clientY !== 0)) {
    return { x: event.clientX, y: event.clientY }
  }
  const bounds = event.currentTarget.getBoundingClientRect()
  return { x: bounds.left, y: bounds.bottom }
}
