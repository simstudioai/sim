'use client'

import type React from 'react'
import { Button, Chip, FieldError, Label, OverflowText } from '@sim/emcn'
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

interface SidebarHeaderProps {
  title: string
  onClose: () => void
  /** Shows a back button before the title. */
  onBack?: () => void
}

/**
 * The header every table sidebar shares: an optional back button, the title, and close.
 */
export function SidebarHeader({ title, onClose, onBack }: SidebarHeaderProps) {
  return (
    <div className='flex min-h-12 items-center justify-between gap-2 border-b border-[var(--border)] px-3 py-2 max-md:pointer-coarse:py-0.5'>
      <div className='flex min-w-0 items-center gap-0.5'>
        {onBack && (
          <Button
            variant='ghost'
            size='icon'
            onClick={onBack}
            className='flex-none max-md:pointer-coarse:size-11'
            aria-label='Back'
          >
            <ArrowLeft className='size-4' />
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
        <X className='size-4' />
      </Button>
    </div>
  )
}

interface SidebarFieldErrorProps {
  children?: React.ReactNode
}

/** A sidebar field's error, inset to line up with {@link RequiredLabel}. Renders nothing when empty. */
export function SidebarFieldError({ children }: SidebarFieldErrorProps) {
  return <FieldError className='pl-0.5'>{children}</FieldError>
}

/** Touch-size floor for the footer's chips on coarse pointers. */
const FOOTER_CHIP_TOUCH = 'max-md:pointer-coarse:min-h-11 max-md:pointer-coarse:min-w-11'

interface SidebarFooterProps {
  onCancel: () => void
  /** `Close` when the sidebar is read-only. */
  cancelLabel?: string
  onSave: () => void
  /** `Create` when the sidebar makes something new. */
  submitLabel?: string
  /** The submit's label while `saving`. */
  pendingLabel?: string
  /** The save is in flight: the submit reads `pendingLabel` and stays disabled. */
  saving: boolean
  /** Save is unavailable for another reason (invalid fields, read-only). */
  disabled?: boolean
  disabledReason?: string
}

/** The Cancel / Save row every table sidebar ends with. */
export function SidebarFooter({
  onCancel,
  cancelLabel = 'Cancel',
  onSave,
  submitLabel = 'Save',
  pendingLabel = 'Saving…',
  saving,
  disabled = false,
  disabledReason,
}: SidebarFooterProps) {
  return (
    <div className='flex items-center justify-end gap-2 border-t border-[var(--border)] px-2 py-3'>
      <Chip size='md' onClick={onCancel} className={FOOTER_CHIP_TOUCH}>
        {cancelLabel}
      </Chip>
      <Chip
        variant='primary'
        onClick={onSave}
        disabled={saving || disabled}
        disabledReason={disabledReason}
        className={FOOTER_CHIP_TOUCH}
      >
        {saving ? pendingLabel : submitLabel}
      </Chip>
    </div>
  )
}
