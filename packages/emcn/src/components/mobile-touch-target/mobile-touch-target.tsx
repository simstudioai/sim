import type { ReactNode } from 'react'
import { cn } from '../../lib/cn'

/**
 * Grows a compact control's hit area to 44px on a touch phone with an invisible `::after`, so its
 * visible box, and every `edge` offset drawn for that box, stay as they are. Chip and the icon
 * Button sizes carry it; a call site never sizes a control up for touch itself.
 *
 * In a row of such controls (`touch-hit` marks each) a control that follows another starts its hit
 * area at its own box rather than reaching back over its neighbour: the earlier control's hit area
 * takes the gap, and the later control paints over it, so a tap on a visible box always lands on
 * that control.
 */
export const touchHitAreaClass =
  "touch-hit relative max-md:pointer-coarse:[.touch-hit+&]:after:left-0 max-md:pointer-coarse:[.touch-hit+&]:after:translate-x-0 max-md:pointer-coarse:after:absolute max-md:pointer-coarse:after:top-1/2 max-md:pointer-coarse:after:left-1/2 max-md:pointer-coarse:after:h-11 max-md:pointer-coarse:after:w-full max-md:pointer-coarse:after:min-w-11 max-md:pointer-coarse:after:-translate-x-1/2 max-md:pointer-coarse:after:-translate-y-1/2 max-md:pointer-coarse:after:content-['']"

/** Expands a compact control's hit area into the space reserved by MobileTouchTarget. */
export const mobileTouchTargetClass =
  "max-md:relative max-md:shrink-0 max-md:pointer-coarse:min-h-0 max-md:pointer-coarse:min-w-0 max-md:after:absolute max-md:after:top-1/2 max-md:after:left-1/2 max-md:after:h-11 max-md:after:w-full max-md:after:min-w-11 max-md:after:-translate-x-1/2 max-md:after:-translate-y-1/2 max-md:after:content-['']"

interface MobileTouchTargetProps {
  enabled: boolean
  square?: boolean
  fullWidth?: boolean
  children: ReactNode
}

/** Reserves a 44px mobile target without enlarging the control's visible surface. */
export function MobileTouchTarget({
  enabled,
  square,
  fullWidth,
  children,
}: MobileTouchTargetProps) {
  return enabled ? (
    <span
      className={cn(
        'contents max-md:inline-flex max-md:h-11 max-md:min-w-11 max-md:shrink-0 max-md:items-center max-md:justify-center',
        square ? 'max-md:w-11' : fullWidth && 'max-md:w-full'
      )}
    >
      {children}
    </span>
  ) : (
    children
  )
}
