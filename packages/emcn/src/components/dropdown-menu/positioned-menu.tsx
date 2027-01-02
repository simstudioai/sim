'use client'

import * as React from 'react'
import { MenuActionItems, type MenuActions } from './actions'
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from './dropdown-menu'

type DropdownMenuContentProps = React.ComponentPropsWithoutRef<typeof DropdownMenuContent>

/** Where a {@link PositionedMenu} opens: viewport coordinates, usually a right-click's pointer. */
export interface MenuPosition {
  x: number
  y: number
  /**
   * The menu edge that lines up with `x`: `end` for a menu raised from a trailing ⋯, so it opens
   * under the ⋯ like a ⋯'s own dropdown.
   * @default 'start'
   */
  align?: 'start' | 'end'
}

interface PositionedMenuProps extends Omit<DropdownMenuContentProps, 'align' | 'side' | 'width'> {
  open: boolean
  position: MenuPosition
  onClose: () => void
  /** @default false */
  modal?: boolean
  /** The rows, rendered by `MenuActionItems`; pass a function to build them only on open. */
  actions?: MenuActions
}

/**
 * The one context menu: a {@link DropdownMenu} opened at a point instead of under a
 * trigger. Owns the invisible anchor, the placement (below the point, 4px off, its left
 * edge at the point unless `position.align` is `end`), the platform's one menu width,
 * and focus on close: a control the chosen item focused (a rename field) keeps it, and
 * otherwise focus goes back to the element that held it when the menu opened (the row a
 * keyboard user opened it from), never to the page body. A caller's `onCloseAutoFocus` runs
 * first. The release of the press that opened the menu (a right-click's button, a long
 * press's finger) never selects the row the menu opened under it; a later press-and-release
 * does. Callers supply `actions` (or, for a menu the data model cannot express, the items
 * as children).
 *
 * @example
 * <PositionedMenu open={isOpen} position={position} onClose={close} actions={() => [renameAction(onRename)]} />
 */
export const PositionedMenu = React.forwardRef<HTMLDivElement, PositionedMenuProps>(
  (
    {
      open,
      position,
      onClose,
      modal = false,
      sideOffset = 4,
      onCloseAutoFocus,
      onPointerUpCapture,
      actions,
      children,
      ...props
    },
    ref
  ) => {
    const openerRef = React.useRef<HTMLElement | null>(null)
    React.useLayoutEffect(() => {
      if (!open) return
      const active = document.activeElement
      openerRef.current = active instanceof HTMLElement && active !== document.body ? active : null
    }, [open])

    const openingPressRef = React.useRef(false)
    React.useLayoutEffect(() => {
      if (!open) return
      openingPressRef.current = true
      const endOpeningPress = () => {
        openingPressRef.current = false
      }
      window.addEventListener('pointerdown', endOpeningPress, true)
      window.addEventListener('pointerup', endOpeningPress)
      window.addEventListener('pointercancel', endOpeningPress)
      return () => {
        window.removeEventListener('pointerdown', endOpeningPress, true)
        window.removeEventListener('pointerup', endOpeningPress)
        window.removeEventListener('pointercancel', endOpeningPress)
      }
    }, [open])

    const ignoreOpeningRelease = (event: React.PointerEvent<HTMLDivElement>) => {
      onPointerUpCapture?.(event)
      if (!openingPressRef.current) return
      openingPressRef.current = false
      event.stopPropagation()
    }

    const restoreFocus = (event: Event) => {
      onCloseAutoFocus?.(event)
      event.preventDefault()
      const active = document.activeElement
      const focusWasLost = !active || active === document.body || active.closest('[role="menu"]')
      const opener = openerRef.current
      openerRef.current = null
      if (focusWasLost && opener?.isConnected) opener.focus({ preventScroll: true })
    }

    return (
      <DropdownMenu open={open} onOpenChange={(next) => !next && onClose()} modal={modal}>
        <DropdownMenuTrigger asChild>
          <div
            className='pointer-events-none fixed size-px'
            style={{ left: position.x, top: position.y }}
            tabIndex={-1}
            aria-hidden
          />
        </DropdownMenuTrigger>
        <DropdownMenuContent
          ref={ref}
          align={position.align ?? 'start'}
          side='bottom'
          width='menu'
          sideOffset={sideOffset}
          onCloseAutoFocus={restoreFocus}
          onPointerUpCapture={ignoreOpeningRelease}
          {...props}
        >
          {actions ? <MenuActionItems actions={actions} /> : children}
        </DropdownMenuContent>
      </DropdownMenu>
    )
  }
)
PositionedMenu.displayName = 'PositionedMenu'
