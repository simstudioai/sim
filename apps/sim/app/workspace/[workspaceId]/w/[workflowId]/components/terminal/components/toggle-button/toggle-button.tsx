'use client'

import type React from 'react'
import { memo } from 'react'
import { Button, cn } from '@sim/emcn'
import { ChevronDown } from '@sim/emcn/icons'

export interface ToggleButtonProps {
  isExpanded: boolean
  onClick: (e: React.MouseEvent) => void
}

/**
 * The terminal's expand/collapse toggle. It ends both terminal headers, so its glyph sits on the
 * header's end line with the hover fill past it.
 */
export const ToggleButton = memo(function ToggleButton({ isExpanded, onClick }: ToggleButtonProps) {
  return (
    <Button
      variant='quiet'
      size='icon-sm'
      edge='end'
      mobileCompact
      onClick={onClick}
      aria-label={isExpanded ? 'Hide logs' : 'Show logs'}
      aria-expanded={isExpanded}
    >
      <ChevronDown
        className={cn(
          'size-3.5 shrink-0 transition-transform duration-100 motion-reduce:transition-none',
          !isExpanded && 'rotate-180'
        )}
      />
    </Button>
  )
})
