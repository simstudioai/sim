'use client'

import type React from 'react'
import { Button, Label, OverflowText } from '@sim/emcn'
import { ArrowLeft, X } from '@sim/emcn/icons'

/**
 * Field label with a trailing required marker, matching the sidebar field
 * rhythm shared by the column-config and workflow sidebars.
 */
export function RequiredLabel({
  htmlFor,
  children,
}: {
  htmlFor?: string
  children: React.ReactNode
}) {
  return (
    <Label htmlFor={htmlFor} className='flex items-baseline gap-1.5 pl-0.5 whitespace-nowrap'>
      {children}
      <span className='ml-0.5'>*</span>
    </Label>
  )
}

/**
 * Inline validation error rendered under a sidebar field.
 */
export function FieldError({ message }: { message: string }) {
  return <p className='pl-0.5 text-caption text-[var(--text-error)]'>{message}</p>
}

interface SidebarHeaderProps {
  title: string
  onClose: () => void
  /** Shows a back button before the title. */
  onBack?: () => void
  backLabel?: string
}

/**
 * The header every table sidebar shares: an optional back button, the title, and close.
 */
export function SidebarHeader({ title, onClose, onBack, backLabel = 'Back' }: SidebarHeaderProps) {
  return (
    <div className='flex min-h-12 items-center justify-between gap-2 border-b border-[var(--border)] px-3 py-2 max-md:pointer-coarse:py-0.5'>
      <div className='flex min-w-0 items-center gap-0.5'>
        {onBack && (
          <Button
            variant='ghost'
            size='icon'
            onClick={onBack}
            className='flex-none max-md:pointer-coarse:size-11'
            aria-label={backLabel}
          >
            <ArrowLeft className='size-[16px]' />
          </Button>
        )}
        <h2 className='flex min-w-0'>
          <OverflowText label={title} className='text-sm text-[var(--text-primary)]' />
        </h2>
      </div>
      <Button
        variant='ghost'
        size='icon'
        onClick={onClose}
        className='flex-none max-md:pointer-coarse:size-11'
        aria-label='Close'
      >
        <X className='size-[16px]' />
      </Button>
    </div>
  )
}
