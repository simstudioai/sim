import type { ComponentType, ReactNode } from 'react'
import { Chip, cn } from '@sim/emcn'
import { CircleAlert } from '@sim/emcn/icons'
import { SettingsQueryErrorState } from '@/app/workspace/[workspaceId]/settings/components/settings-empty-state'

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
      className={cn(
        'flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-lg px-3 py-2.5 text-small',
        TONES[tone]
      )}
    >
      <div className='flex min-w-0 flex-1 basis-[240px] items-start gap-2.5'>
        <Icon className='mt-[3px] size-[14px] shrink-0' />
        <p className='min-w-0 flex-1 leading-5 text-pretty'>{children}</p>
      </div>
      {action}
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

/**
 * Says that what is shown was loaded earlier and could not be brought up to date. Trying again also
 * covers what has nothing to show yet, which then needs no message of its own.
 */
export function RefreshFailed({ queries }: RefreshFailedProps) {
  const failed = queries.filter(({ isError }) => isError)
  if (!failed.some(({ data }) => data !== undefined)) return null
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

interface LoadFailedProps {
  message: string
  isRetrying: boolean
  onRetry: () => void
}

/** In place of what could not be loaded, in plain words: a server's answer can be a bare status. */
export function LoadFailed({ message, isRetrying, onRetry }: LoadFailedProps) {
  return (
    <SettingsQueryErrorState
      variant='inline'
      error={null}
      fallback={message}
      isRetrying={isRetrying}
      onRetry={onRetry}
    />
  )
}
