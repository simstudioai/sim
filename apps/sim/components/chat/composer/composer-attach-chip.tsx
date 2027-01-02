'use client'

import { forwardRef } from 'react'
import { Chip, type ChipProps } from '@sim/emcn'
import { Plus } from '@sim/emcn/icons'

type ComposerAttachChipProps = Omit<ChipProps, 'shape' | 'iconOnly' | 'leftIcon' | 'edge'>

/**
 * The composer's attach `+`, first in its toolbar with its glyph on the text's edge. It opens the
 * file picker, or the menu its host wraps it in.
 */
export const ComposerAttachChip = forwardRef<HTMLButtonElement, ComposerAttachChipProps>(
  function ComposerAttachChip({ 'aria-label': ariaLabel = 'Add files', ...props }, ref) {
    return (
      <Chip
        {...props}
        ref={ref}
        shape='round'
        iconOnly
        edge='start'
        leftIcon={Plus}
        aria-label={ariaLabel}
      />
    )
  }
)
