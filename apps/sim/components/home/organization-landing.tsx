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

interface HomeHeaderRowProps {
  children: ReactNode
}

/**
 * Home's top bar row. From desktop width its tabs and New line up with the column under it: the
 * same page inset as the column, and the same centred width.
 */
export function HomeHeaderRow({ children }: HomeHeaderRowProps) {
  return (
    <div
      className={cn(
        RESOURCE_HEADER_CLASSES.content,
        'lg:pr-[max(var(--resource-header-fixed-reserve),var(--spacing-page-inline))] lg:pl-page-inline'
      )}
    >
      <div className='mx-auto flex w-full max-w-home min-w-0 items-center gap-1'>{children}</div>
    </div>
  )
}

/**
 * Home's one frame, for every mode, for Search results and for workspace Home: the top bar, then the header over a
 * full-width composer, top-aligned in the page column. The greeting sits at one height with or
 * without the top bar: 56px down on a phone (the 44px bar plus 12px) and 68px from desktop width
 * (the 48px bar plus 20px), where workspace Home's does. The greeting, the composer and the
 * sections' labels share one content edge; rows below overhang it by their own inset.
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
      {header && <HomeHeaderRow>{header}</HomeHeaderRow>}
      <div
        className={cn(
          'min-h-0 flex-1 [scrollbar-gutter:stable] overflow-y-auto px-4 pb-8 md:px-page-inline md:pb-page-block',
          header ? 'pt-3 md:pt-5' : 'pt-14 md:pt-17'
        )}
      >
        <div className='mx-auto flex w-full max-w-home flex-col'>
          <HomeHeader heading={heading} firstName={firstName} action={action} />
          <div className='relative w-full *:max-w-none'>{children}</div>
        </div>
      </div>
    </div>
  )
}
