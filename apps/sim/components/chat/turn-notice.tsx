import type { ReactNode } from 'react'
import { cn } from '@sim/emcn'
import { CircleStop, TriangleAlert } from '@sim/emcn/icons'

/** A stopped turn's line, and what `TurnStatus` announces for it. */
export const RESPONSE_STOPPED = 'Response stopped'

interface TurnNoticeProps {
  /** `stopped`: the user ended the turn. `error`: it failed. */
  tone: 'stopped' | 'error'
  children: ReactNode
  /** One follow-up control, such as `Try again`, trailing the line. */
  action?: ReactNode
}

/**
 * How a turn ended, in the reply's tail: a stop in muted ink, a failure in the error ink. The chat's
 * `TurnStatus` announces the outcome, so the line itself is not a live region.
 */
export function TurnNotice({ tone, children, action }: TurnNoticeProps) {
  const isError = tone === 'error'
  const Icon = isError ? TriangleAlert : CircleStop
  return (
    <div className='flex flex-wrap items-center gap-x-2 gap-y-1'>
      <span className='flex min-w-0 items-center gap-2'>
        <Icon
          aria-hidden
          className={cn(
            'size-4 shrink-0',
            isError ? 'text-[var(--text-error)]' : 'text-[var(--text-icon)]'
          )}
        />
        <span
          className={cn(
            'min-w-0 text-sm',
            isError ? 'text-[var(--text-error)]' : 'text-[var(--text-muted)]'
          )}
        >
          {children}
        </span>
      </span>
      {action}
    </div>
  )
}
