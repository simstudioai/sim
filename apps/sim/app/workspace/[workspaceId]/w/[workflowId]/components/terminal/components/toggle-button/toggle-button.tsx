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
 * Toggle button component for terminal expand/collapse
 */
export const ToggleButton = memo(function ToggleButton({ isExpanded, onClick }: ToggleButtonProps) {
  return (
    <Button
      variant='quiet'
      size='icon-sm'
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
