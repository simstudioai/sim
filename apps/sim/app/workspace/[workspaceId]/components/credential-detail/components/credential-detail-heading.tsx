import type { ReactNode } from 'react'
import { OverflowText } from '@sim/emcn'

interface CredentialDetailHeadingProps {
  /** Leading visual (icon tile or brand tile). */
  leading: ReactNode
  title: ReactNode
  subtitle?: ReactNode
}

/** Header row shared by credential detail surfaces: the leading mark, the title, and a muted subtitle. */
export function CredentialDetailHeading({
  leading,
  title,
  subtitle,
}: CredentialDetailHeadingProps) {
  return (
    <div className='flex min-w-0 items-center gap-2'>
      {leading}
      <div className='flex min-w-0 flex-col justify-center gap-0.5'>
        {typeof title === 'string' ? (
          <OverflowText label={title} className='text-sm text-[var(--text-primary)]' />
        ) : (
          <span className='truncate text-sm text-[var(--text-primary)]'>{title}</span>
        )}
        {typeof subtitle === 'string' && subtitle ? (
          <OverflowText
            label={subtitle}
            className='text-caption leading-[18px] text-[var(--text-muted)]'
          />
        ) : subtitle ? (
          <span className='truncate text-caption leading-[18px] text-[var(--text-muted)]'>
            {subtitle}
          </span>
        ) : null}
      </div>
    </div>
  )
}
