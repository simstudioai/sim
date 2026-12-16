import type { ComponentType, ReactNode } from 'react'
import { Chip, cn } from '@sim/emcn'
import { CircleAlert } from '@sim/emcn/icons'

const TONES = {
  warning:
    'bg-[color-mix(in_srgb,var(--badge-amber-bg)_45%,transparent)] text-[var(--badge-amber-text)]',
  error:
    'bg-[color-mix(in_srgb,var(--badge-error-bg)_45%,transparent)] text-[var(--badge-error-text)]',
  neutral: 'bg-[var(--surface-active)] text-[var(--text-body)]',
} as const

interface NoticeProps {
  tone: keyof typeof TONES
  icon: ComponentType<{ className?: string }>
  children: ReactNode
  action?: ReactNode
}

/** Something about the whole import the person should know before anything else on the page. */
export function Notice({ tone, icon: Icon, children, action }: NoticeProps) {
  return (
    <div
      role={tone === 'error' ? 'alert' : 'status'}
      className={cn('flex items-start gap-2.5 rounded-lg px-3 py-2.5 text-small', TONES[tone])}
    >
      <Icon className='mt-[3px] size-[14px] shrink-0' />
      <div className='flex min-w-0 flex-1 flex-wrap items-center justify-between gap-x-4 gap-y-2'>
        <p className='min-w-0 flex-1 basis-[220px] text-pretty leading-5'>{children}</p>
        {action}
      </div>
    </div>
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

/** Says that what is shown was loaded earlier and could not be brought up to date. */
export function RefreshFailed({ queries }: RefreshFailedProps) {
  const failed = queries.filter(({ data, isError }) => isError && data !== undefined)
  if (failed.length === 0) return null
  return (
    <Notice
      tone='error'
      icon={CircleAlert}
      action={
        <Chip
          variant='border'
          disabled={failed.some(({ isFetching }) => isFetching)}
          onClick={() => {
            for (const query of failed) void query.refetch()
          }}
        >
          Try again
        </Chip>
      }
    >
      Couldn't refresh this page, so it may be out of date.
    </Notice>
  )
}
