import type { ComponentType, ReactNode } from 'react'
import { Banner, cn } from '@sim/emcn'
import { ResourceLoadError } from '@/components/resource-states'

interface NoticeProps {
  /** A failure reads in the error tone and is announced; anything else is a quiet status. */
  isError?: boolean
  icon: ComponentType<{ className?: string }>
  children: ReactNode
  action?: ReactNode
}

/** Something about the whole import the person should know before anything else on the page. */
export function Notice({ isError = false, icon: Icon, children, action }: NoticeProps) {
  return (
    <Banner
      variant={isError ? 'destructive' : 'default'}
      role={isError ? 'alert' : 'status'}
      className={cn('rounded-lg px-3', isError && 'text-[var(--badge-error-text)]')}
    >
      <div className='flex flex-wrap items-center justify-between gap-x-4 gap-y-2 text-sm'>
        <div className='flex min-w-0 flex-1 basis-60 items-start gap-2'>
          <Icon className='mt-0.75 size-3.5 shrink-0' />
          <p className='min-w-0 flex-1 leading-5 text-pretty'>{children}</p>
        </div>
        {action}
      </div>
    </Banner>
  )
}

interface RefreshFailedProps {
  queries: {
    data: unknown
    isError: boolean
    isFetching: boolean
    refetch: () => Promise<unknown>
  }[]
}

/**
 * Says that what is shown was loaded earlier and could not be brought up to date. Trying again also
 * covers what has nothing to show yet, which then needs no message of its own.
 */
export function RefreshFailed({ queries }: RefreshFailedProps) {
  const failed = queries.filter(({ isError }) => isError)
  if (!failed.some(({ data }) => data !== undefined)) return null
  return (
    <ResourceLoadError
      message="Couldn't refresh this page, so it may be out of date"
      isRetrying={failed.some(({ isFetching }) => isFetching)}
      onRetry={() => {
        for (const query of failed) void query.refetch()
      }}
    />
  )
}
