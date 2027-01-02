import type { ComponentProps } from 'react'
import { cn } from '@sim/emcn'

interface PanelSectionHeaderProps extends ComponentProps<'div'> {
  /**
   * Draws the band's top edge. Off for a band that hangs from the top of a framed
   * pane (the canvas preview), which rounds its bottom corners instead.
   */
  topBorder?: boolean
}

/**
 * The grey sub-header band under the panel's tabs and atop the canvas preview: the
 * title on the left, its quiet icon buttons on the right. Its 1px pull and 1px line cancel, so
 * its 8px inset puts the tile or title on the panel's content line, with the tabs and fields.
 */
export function PanelSectionHeader({
  topBorder = true,
  className,
  ...props
}: PanelSectionHeaderProps) {
  return (
    <div
      className={cn(
        '-mx-px flex shrink-0 items-center justify-between gap-2 border border-[var(--border)] bg-[var(--surface-4)] px-2 py-1.5',
        !topBorder && 'rounded-b-sm border-t-0',
        className
      )}
      {...props}
    />
  )
}
