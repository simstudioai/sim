'use client'

import { SIM_SUPPORT_EMAIL } from '@sim/utils/site'

export function InterfacesSupportFooter() {
  return (
    <div className='pb-8 text-center text-caption leading-relaxed text-[var(--text-muted)]'>
      Need help?{' '}
      <a
        href={`mailto:${SIM_SUPPORT_EMAIL}`}
        className='text-[var(--text-muted)] underline-offset-4 transition-colors hover-hover:text-[var(--text-primary)] hover-hover:underline'
      >
        Contact support
      </a>
    </div>
  )
}
