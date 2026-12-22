import type { ReactNode } from 'react'
import { cn } from '@sim/emcn'
import { HomeHeader } from '@/components/home/home-header'
import { RESOURCE_HEADER_CLASSES } from '@/app/workspace/[workspaceId]/home/components/mothership-view/components/resource-tabs/resource-tab-controls'

interface OrganizationLandingProps {
  /** A fixed heading; without one the page greets the viewer as Home does. */
  heading?: string
  firstName?: string
  /** One control on the heading's right, such as Customize Home. */
  action?: ReactNode
  /** Home's top bar: the mode tabs and New chat or New search. */
  header?: ReactNode
  children: ReactNode
}

/**
 * Home's one frame, for every mode and for Search results: the top bar, then the header over a
 * full-width composer, top-aligned in the page column. The top bar's height comes out of the
 * page's top padding, so the greeting sits where workspace Home's does, level with the sidebar's
 * first row.
 */
export function OrganizationLanding({
  heading,
  firstName,
  action,
  header,
  children,
}: OrganizationLandingProps) {
  return (
    <div className={cn('flex min-h-0 flex-1 flex-col', RESOURCE_HEADER_CLASSES.layout)}>
      {header && <div className={RESOURCE_HEADER_CLASSES.content}>{header}</div>}
      <div
        className={cn(
          'min-h-0 flex-1 [scrollbar-gutter:stable_both-edges] overflow-y-auto px-3 pt-14 pb-8 md:px-page-inline md:py-page-block',
          header &&
            'pt-[calc(3.5rem-var(--resource-header-controls-height))] md:pt-[calc(var(--spacing-page-block)-var(--resource-header-controls-height))]'
        )}
      >
        <div className='mx-auto flex w-full max-w-page flex-col'>
          <HomeHeader heading={heading} firstName={firstName} action={action} />
          <div className='relative w-full *:max-w-none'>{children}</div>
        </div>
      </div>
    </div>
  )
}
