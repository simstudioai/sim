'use client'

import { DropdownMenuItem, DropdownMenuShortcut } from '@sim/emcn'
import { RefreshCw, ZoomIn, ZoomOut } from '@sim/emcn/icons'
import { formatShortcut } from '@/lib/core/utils/platform'

/** A surface's current zoom and its bounds, all in percent. */
export interface ResourceZoomState {
  level: number
  min: number
  max: number
  actualSize: number
}

interface ResourceZoomMenuItemsProps {
  onZoomIn: () => void
  onZoomOut: () => void
  onActualSize: () => void
  /** Where the surface knows its zoom, a command that would change nothing is disabled. */
  zoom?: ResourceZoomState
}

/** Shared zoom commands used by Browser and Terminal resource menus. */
export function ResourceZoomMenuItems({
  onZoomIn,
  onZoomOut,
  onActualSize,
  zoom,
}: ResourceZoomMenuItemsProps) {
  return (
    <>
      <DropdownMenuItem onSelect={onZoomIn} disabled={zoom ? zoom.level >= zoom.max : false}>
        <ZoomIn />
        Zoom in
        <DropdownMenuShortcut>{formatShortcut('+')}</DropdownMenuShortcut>
      </DropdownMenuItem>
      <DropdownMenuItem onSelect={onZoomOut} disabled={zoom ? zoom.level <= zoom.min : false}>
        <ZoomOut />
        Zoom out
        <DropdownMenuShortcut>{formatShortcut('−')}</DropdownMenuShortcut>
      </DropdownMenuItem>
      <DropdownMenuItem
        onSelect={onActualSize}
        disabled={zoom ? Math.round(zoom.level) === Math.round(zoom.actualSize) : false}
      >
        <RefreshCw />
        Actual size
        <DropdownMenuShortcut>{formatShortcut('0')}</DropdownMenuShortcut>
      </DropdownMenuItem>
    </>
  )
}
