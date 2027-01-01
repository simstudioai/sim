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
  /**
   * Pulls the row out by its own 8px padding, so the box sits on the edge of the title or text
   * above it and the hover fill reaches past it: a row under a field title or a caption. Leave it
   * off in a list whose other rows keep the padding, or where a parent already bleeds the list.
   */
  bleed?: boolean
  /** Layout only, such as an indent. */
  className?: string
}

/**
 * The one checkbox list row: a 30px row whose label toggles the box, with the row hover tint and
 * 8px between the box, any mark and the label. Controls in `trailing` sit outside the label.
 * The box sits in a 20px band at the top of the label, so it centres on a one-line label and
 * stays on the first line when the label runs to two.
 * The label is the hit area, so the box drops its own enlarged one, which would reach into the
 * next row of a gapless stack.
 */
export function CheckboxRow({
  id,
  children,
  trailing,
  bleed = false,
  className,
  ...checkbox
}: CheckboxRowProps) {
  return (
    <div
      className={cn(
        'flex min-h-7.5 min-w-0 items-center gap-2 rounded-lg px-2 transition-colors',
        !checkbox.disabled && 'hover-hover:bg-[var(--surface-hover)]',
        bleed && '-mx-2',
        className
      )}
    >
      <label
        htmlFor={id}
        className={cn(
          'flex min-w-0 flex-1 items-center gap-2 self-stretch py-1.25',
          checkbox.disabled ? 'cursor-not-allowed' : 'cursor-pointer'
        )}
      >
        <span className='flex h-5 shrink-0 items-center self-start'>
          <Checkbox id={id} className='before:hidden' {...checkbox} />
        </span>
        {children}
      </label>
      {trailing}
    </div>
  )
}
