import type { ReactNode } from 'react'
import { Label } from '@sim/emcn'

interface SettingsRowProps {
  label: ReactNode
  /** The control's `id`, so clicking the label focuses or toggles it. */
  htmlFor?: string
  /** A muted line under the label. */
  description?: ReactNode
  /** Sits beside the label, outside it, such as a status badge. */
  accessory?: ReactNode
  /** A 32px mark before the label and description, such as an avatar or a plan's tile. */
  leading?: ReactNode
  /** The control or value on the right: a switch, a select, a chip, a line of text. */
  children?: ReactNode
}

/**
 * A setting on one line: the label (14px body ink, and an optional 13px muted description 4px
 * under it) on the left, its control 24px away on the right. The one label-and-control row on
 * every settings page; inside a section's card a row is at least 40px tall (42px with a
 * description), 24px from the next. A short control (a chip, a value, a switch) stays on the
 * label's line at any width; in a section under 416px a select fills the row under its label.
 */
export function SettingsRow({
  label,
  htmlFor,
  description,
  accessory,
  leading,
  children,
}: SettingsRowProps) {
  return (
    <div className='flex min-h-5 flex-wrap items-center justify-between gap-x-6 gap-y-2 in-data-[settings-frame]:min-h-10'>
      <div className='flex min-w-0 flex-1 basis-32 items-center gap-3'>
        {leading != null && (
          <div className='flex size-8 shrink-0 items-center justify-center'>{leading}</div>
        )}
        <div className='flex min-w-0 flex-1 flex-col gap-1'>
          <div className='flex items-center gap-1.5'>
            {htmlFor ? (
              <Label htmlFor={htmlFor} className='leading-5'>
                {label}
              </Label>
            ) : (
              <Label asChild className='leading-5'>
                <span>{label}</span>
              </Label>
            )}
            {accessory}
          </div>
          {description != null && (
            <p className='text-control text-[var(--text-muted)]'>{description}</p>
          )}
        </div>
      </div>
      {children != null && (
        <div className='ml-auto flex shrink-0 items-center justify-end gap-2 @max-[26rem]/section:has-[>div>[aria-haspopup]]:w-full @max-[26rem]/section:[&>div:has(>[aria-haspopup])]:w-full'>
          {children}
        </div>
      )}
    </div>
  )
}
