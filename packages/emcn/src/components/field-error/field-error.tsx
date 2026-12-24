import { forwardRef, type HTMLAttributes } from 'react'
import { cn } from '../../lib/cn'

/**
 * The one inline field error: a caption line in the error ink under (or beside) the field it
 * names, announced as it appears. Renders nothing without children, so a caller passes the
 * message or `null`. A failed save is a toast, never this line.
 */
export const FieldError = forwardRef<HTMLParagraphElement, HTMLAttributes<HTMLParagraphElement>>(
  ({ className, children, ...props }, ref) => {
    if (!children) return null
    return (
      <p
        ref={ref}
        role='alert'
        className={cn('text-caption text-[var(--text-error)]', className)}
        {...props}
      >
        {children}
      </p>
    )
  }
)

FieldError.displayName = 'FieldError'
