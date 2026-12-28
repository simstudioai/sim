import type { ReactNode } from 'react'
import {
  Badge,
  badgeVariants,
  chipHoverSurfaceClass,
  cn,
  focusRingClass,
  focusRingOutsetClass,
  OverflowText,
} from '@sim/emcn'
import { X } from '@sim/emcn/icons'

interface ResourceMentionProps {
  icon: ReactNode
  title: string
  onSelect?: () => void
  onRemove?: () => void
  removeLabel?: string
  ariaLabel?: string
  variant?: 'mono' | 'field'
}

export function ResourceMention({
  icon,
  title,
  onSelect,
  onRemove,
  removeLabel,
  ariaLabel,
  variant = 'mono',
}: ResourceMentionProps) {
  const classes = cn(badgeVariants({ variant }), 'max-w-full align-middle')
  const content = (
    <>
      {icon}
      <OverflowText label={title} focusTarget='nearest-interactive' />
    </>
  )
  if (onRemove) {
    return (
      <Badge
        variant={variant}
        className='max-w-full align-middle'
        rightIcon={X}
        onRightIconClick={onRemove}
        rightIconLabel={removeLabel ?? `Remove ${title}`}
      >
        {onSelect ? (
          <button
            type='button'
            onClick={onSelect}
            aria-label={ariaLabel}
            className={cn('inline-flex min-w-0 items-center gap-0.5', focusRingOutsetClass)}
          >
            {content}
          </button>
        ) : (
          content
        )}
      </Badge>
    )
  }
  if (!onSelect) return <span className={classes}>{content}</span>
  return (
    <button
      type='button'
      onClick={onSelect}
      aria-label={ariaLabel}
      className={cn(
        classes,
        'cursor-pointer transition-colors',
        chipHoverSurfaceClass,
        focusRingClass
      )}
    >
      {content}
    </button>
  )
}
