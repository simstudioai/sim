'use client'

import type { HTMLAttributes, ReactNode } from 'react'
import { cva, type VariantProps } from 'class-variance-authority'
import { cn } from '../../lib/cn'
import { Chip } from '../chip/chip'

const bannerVariants = cva('shrink-0 px-6 py-2.5', {
  variants: {
    variant: {
      default: 'bg-[var(--surface-active)]',
      destructive: 'bg-[var(--badge-error-bg)]',
      /** A limit reached or a state to act on that is not a failure: amber tint and ink. */
      warning: 'bg-[var(--badge-amber-bg)] text-[var(--badge-amber-text)]',
    },
  },
  defaultVariants: {
    variant: 'default',
  },
})

export interface BannerProps
  extends HTMLAttributes<HTMLDivElement>, VariantProps<typeof bannerVariants> {
  actionDisabled?: boolean
  /** Why the action is disabled, shown as its tooltip. A pending `actionLabel` (`Opening…`) already says why. */
  actionDisabledReason?: string
  actionLabel?: ReactNode
  children?: ReactNode
  onAction?: () => void
  text?: ReactNode
  textClassName?: string
}

export function Banner({
  actionDisabled,
  actionDisabledReason,
  actionLabel,
  children,
  className,
  onAction,
  text,
  textClassName,
  variant,
  ...props
}: BannerProps) {
  return (
    <div className={cn(bannerVariants({ variant }), className)} {...props}>
      {children ?? (
        <div className='mx-auto flex max-w-350 items-center justify-between gap-3'>
          <p
            className={cn(
              'text-sm',
              variant === 'destructive' && 'text-[var(--text-error)]',
              textClassName
            )}
          >
            {text}
          </p>
          {actionLabel ? (
            <Chip
              variant='border-shadow'
              size='sm'
              className='shrink-0'
              onClick={onAction}
              disabled={actionDisabled}
              disabledReason={actionDisabledReason}
            >
              {actionLabel}
            </Chip>
          ) : null}
        </div>
      )}
    </div>
  )
}
