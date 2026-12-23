'use client'

import type { ComponentPropsWithoutRef, ReactNode } from 'react'
import { cn } from '../../lib/cn'
import { Checkbox } from '../checkbox/checkbox'

type CheckboxRootProps = ComponentPropsWithoutRef<typeof Checkbox>

interface CheckboxRowProps extends Pick<
  CheckboxRootProps,
  | 'checked'
  | 'onCheckedChange'
  | 'disabled'
  | 'size'
  | 'aria-label'
  | 'aria-labelledby'
  | 'aria-describedby'
> {
  /** The checkbox's id; the row's label points at it, so the whole row toggles the box. */
  id: string
  /** What the box chooses: a label, or a mark and a label (an avatar, an icon). */
  children: ReactNode
  /** Controls after the label that act on their own, such as a disclosure button. */
  trailing?: ReactNode
  /** Top-align the box with the first line, for a label over a second line. */
  alignStart?: boolean
  /** Layout only, such as an indent. */
  className?: string
}

/**
 * The one checkbox list row: a 30px row whose label toggles the box, with the row hover tint and
 * 8px between the box, any mark and the label. Controls in `trailing` sit outside the label.
 * The label is the hit area, so the box drops its own enlarged one, which would reach into the
 * next row of a gapless stack.
 */
export function CheckboxRow({
  id,
  children,
  trailing,
  alignStart = false,
  className,
  ...checkbox
}: CheckboxRowProps) {
  return (
    <div
      className={cn(
        'flex min-h-7.5 min-w-0 items-center gap-2 rounded-lg px-2 transition-colors hover-hover:bg-[var(--surface-hover)]',
        className
      )}
    >
      <label
        htmlFor={id}
        className={cn(
          'flex min-w-0 flex-1 cursor-pointer gap-2 self-stretch py-1.25',
          alignStart ? 'items-start' : 'items-center'
        )}
      >
        <Checkbox id={id} className={cn('before:hidden', alignStart && 'mt-0.5')} {...checkbox} />
        {children}
      </label>
      {trailing}
    </div>
  )
}
