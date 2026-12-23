import type { ReactNode } from 'react'
import { cn, Label } from '@sim/emcn'

interface SettingsFieldProps {
  label: ReactNode
  /** The control's `id`, so clicking the label focuses it. Omit for a read-only value. */
  htmlFor?: string
  /** A muted line under the control: a format, a limit, a consequence. */
  hint?: ReactNode
  /** Replaces the hint while the value is invalid. */
  error?: ReactNode
  /** Wraps long unbroken values (a URL, a key) instead of overflowing. */
  breakAll?: boolean
  children: ReactNode
}

/**
 * The one stacked field on a settings page: a body-ink label over its control or read-only value,
 * then a 12px hint or error under it. A setting that fits on one line is a `SettingsRow` instead.
 *
 * Renders a string value as the value paragraph itself, so callers never restate its type tokens.
 */
export function SettingsField({
  label,
  htmlFor,
  hint,
  error,
  breakAll = false,
  children,
}: SettingsFieldProps) {
  return (
    <div className='flex flex-col gap-2'>
      {htmlFor ? (
        <Label htmlFor={htmlFor} className='leading-5'>
          {label}
        </Label>
      ) : (
        <span className='text-sm text-[var(--text-primary)]'>{label}</span>
      )}
      {typeof children === 'string' ? (
        <p className={cn('text-sm text-[var(--text-primary)]', breakAll && 'break-all')}>
          {children}
        </p>
      ) : (
        children
      )}
      {error ? (
        <p role='alert' className='text-caption text-[var(--text-error)]'>
          {error}
        </p>
      ) : hint ? (
        <p className='text-caption text-[var(--text-muted)]'>{hint}</p>
      ) : null}
    </div>
  )
}
