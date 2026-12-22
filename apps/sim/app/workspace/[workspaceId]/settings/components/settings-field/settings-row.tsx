import type { ReactNode } from 'react'
import { Label } from '@sim/emcn'

interface SettingsRowProps {
  label: ReactNode
  /** The control's `id`, so clicking the label focuses or toggles it. */
  htmlFor?: string
  /** A muted line under the label. */
  description?: ReactNode
  /** Sits beside the label, outside it, such as an info tooltip. */
  accessory?: ReactNode
  /** The control or value on the right: a switch, a select, a chip, a line of text. */
  children?: ReactNode
}

/**
 * A setting on one line: the label (and an optional muted description) on the left, its
 * control on the right. The one label-and-control row on every settings page.
 */
export function SettingsRow({
  label,
  htmlFor,
  description,
  accessory,
  children,
}: SettingsRowProps) {
  return (
    <div className='flex min-h-[30px] items-center justify-between gap-4'>
      <div className='flex min-w-0 flex-col gap-0.5'>
        <div className='flex items-center gap-1.5'>
          {htmlFor ? (
            <Label htmlFor={htmlFor}>{label}</Label>
          ) : (
            <Label asChild>
              <span>{label}</span>
            </Label>
          )}
          {accessory}
        </div>
        {description != null && (
          <p className='text-caption text-[var(--text-muted)]'>{description}</p>
        )}
      </div>
      {children != null && <div className='flex shrink-0 items-center gap-2'>{children}</div>}
    </div>
  )
}
