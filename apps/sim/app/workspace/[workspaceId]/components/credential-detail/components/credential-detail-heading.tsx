import type { ReactNode } from 'react'
import { cn, OverflowText, pageHeadingClassName } from '@sim/emcn'

interface CredentialDetailHeadingProps {
  /** Leading visual (icon tile or brand tile). */
  leading: ReactNode
  title: ReactNode
  subtitle?: ReactNode
}

/**
 * Header row shared by credential detail surfaces: the leading mark, the title at the page
 * heading size, and a muted subtitle under it, 12px from the mark as in the design's detail
 * heading.
 */
export function CredentialDetailHeading({
  leading,
  title,
  subtitle,
}: CredentialDetailHeadingProps) {
  return (
    <div className='flex min-w-0 items-center gap-3'>
      {leading}
      <div className='flex min-w-0 flex-col justify-center'>
        <h1 className='min-w-0'>
          {typeof title === 'string' ? (
            <OverflowText label={title} className={cn(pageHeadingClassName, 'text-nowrap')} />
          ) : (
            <span className={cn(pageHeadingClassName, 'block truncate text-nowrap')}>{title}</span>
          )}
        </h1>
        {typeof subtitle === 'string' && subtitle ? (
          <OverflowText label={subtitle} className='text-sm text-[var(--text-muted)]' />
        ) : subtitle ? (
          <span className='truncate text-sm text-[var(--text-muted)]'>{subtitle}</span>
        ) : null}
      </div>
    </div>
  )
}
