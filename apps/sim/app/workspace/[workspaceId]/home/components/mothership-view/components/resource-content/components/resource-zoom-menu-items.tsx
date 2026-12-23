'use client'

import { DropdownMenuItem, DropdownMenuShortcut } from '@sim/emcn'
import { Undo, ZoomIn, ZoomOut } from '@sim/emcn/icons'
import { formatShortcut } from '@/lib/core/utils/platform'

interface ResourceZoomMenuItemsProps {
  onZoomIn: () => void
  onZoomOut: () => void
  onActualSize: () => void
}

/** Shared zoom commands used by Browser and Terminal resource menus. */
export function ResourceZoomMenuItems({
  onZoomIn,
  onZoomOut,
  onActualSize,
}: ResourceZoomMenuItemsProps) {
  return (
    <>
      <DropdownMenuItem onSelect={onZoomIn}>
        <ZoomIn />
        Zoom in
        <DropdownMenuShortcut>{formatShortcut('+')}</DropdownMenuShortcut>
      </DropdownMenuItem>
      <DropdownMenuItem onSelect={onZoomOut}>
        <ZoomOut />
        Zoom out
        <DropdownMenuShortcut>{formatShortcut('−')}</DropdownMenuShortcut>
      </DropdownMenuItem>
      <DropdownMenuItem onSelect={onActualSize}>
        <Undo />
        Actual size
        <DropdownMenuShortcut>{formatShortcut('0')}</DropdownMenuShortcut>
      </DropdownMenuItem>
    </>
  )
}
