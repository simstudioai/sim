import type { ReactNode } from 'react'
import { HomeHeader } from '@/components/home/home-header'

interface OrganizationLandingProps {
  /** A fixed heading; without one the page greets the viewer as Home does. */
  heading?: string
  firstName?: string
  /** One control on the heading's right, such as Customize Home. */
  action?: ReactNode
  children: ReactNode
}

/** The Home and Search landing page: header over a full-width composer, top-aligned in the page column. */
export function OrganizationLanding({
  heading,
  firstName,
  action,
  children,
}: OrganizationLandingProps) {
  return (
    <div className='min-h-0 flex-1 [scrollbar-gutter:stable_both-edges] overflow-y-auto px-3 pt-14 pb-8 md:px-page-inline md:py-page-block'>
      <div className='mx-auto flex w-full max-w-page flex-col'>
        <HomeHeader heading={heading} firstName={firstName} action={action} />
        <div className='relative w-full *:max-w-none'>{children}</div>
      </div>
    </div>
  )
}
