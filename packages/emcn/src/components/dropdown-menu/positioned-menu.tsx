'use client'

import * as React from 'react'
import { MenuActionItems, type MenuActions } from './actions'
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from './dropdown-menu'

type DropdownMenuContentProps = React.ComponentPropsWithoutRef<typeof DropdownMenuContent>

interface PositionedMenuProps extends Omit<DropdownMenuContentProps, 'align' | 'side' | 'width'> {
  open: boolean
  /** Viewport coordinates the menu opens at, usually the pointer of a right-click. */
  position: { x: number; y: number }
  onClose: () => void
  /** @default false */
  modal?: boolean
  /** The rows, rendered by `MenuActionItems`; pass a function to build them only on open. */
  actions?: MenuActions
}

/**
 * The one context menu: a {@link DropdownMenu} opened at a point instead of under a
 * trigger. Owns the invisible anchor, the placement (below-right of the point, 4px
 * off), the platform's one menu width, and focus on close: a control the chosen item
 * focused (a rename field) keeps it, and otherwise focus goes back to the element that
 * held it when the menu opened (the row a keyboard user opened it from), never to the
 * page body. A caller's `onCloseAutoFocus` runs first. Callers supply `actions` (or, for a
 * menu the data model cannot express, the items as children).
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
          align='start'
          side='bottom'
          width='menu'
          sideOffset={sideOffset}
          onCloseAutoFocus={restoreFocus}
          {...props}
        >
          {actions ? <MenuActionItems actions={actions} /> : children}
        </DropdownMenuContent>
      </DropdownMenu>
    )
  }
)
PositionedMenu.displayName = 'PositionedMenu'
