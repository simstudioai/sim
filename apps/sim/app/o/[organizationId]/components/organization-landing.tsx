import type { ReactNode } from 'react'

interface OrganizationLandingProps {
  heading: string
  children: ReactNode
}

/** The Home and Search landing page: heading over a full-width composer, top-aligned in the page column. */
export function OrganizationLanding({ heading, children }: OrganizationLandingProps) {
  return (
    <div className='min-h-0 flex-1 [scrollbar-gutter:stable_both-edges] overflow-y-auto px-3 pt-14 pb-8 md:px-12 md:py-[54px]'>
      <div className='mx-auto flex w-full max-w-[81rem] flex-col'>
        <h1 className='mb-8 text-2xl font-medium tracking-[-0.02em] text-[var(--text-primary)]'>
          {heading}
        </h1>
        <div className='relative w-full *:max-w-none'>{children}</div>
      </div>
    </div>
  )
}
