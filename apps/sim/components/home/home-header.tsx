'use client'

import type { ReactNode } from 'react'
import { SimWordmark } from '@sim/emcn'
import { useHydrated } from '@/hooks/use-hydrated'

/** The line under Home's greeting. */
const HOME_DESCRIPTION = 'Your company’s knowledge and work, connected by Sim.'

function greetingAt(hour: number): string {
  if (hour < 12) return 'Good morning'
  return hour < 18 ? 'Good afternoon' : 'Good evening'
}

interface HomeHeaderProps {
  /** Replaces the time-of-day greeting and its description, as on Search and in plan mode. */
  heading?: string
  firstName?: string
  /** One control on the greeting's right, such as Customize Home. */
  action?: ReactNode
  /** Shows the Sim logotype row between the greeting and the composer. */
  wordmark?: boolean
}

/**
 * Home's page header: a greeting in the browser's local time with a description, or a fixed
 * heading, then the Sim logotype row. The greeting waits for hydration, since the server cannot
 * know the viewer's hour; its line holds its height meanwhile.
 */
export function HomeHeader({ heading, firstName, action, wordmark = false }: HomeHeaderProps) {
  const hydrated = useHydrated()
  const greeting = hydrated ? greetingAt(new Date().getHours()) : ''
  const title = heading ?? (greeting && firstName ? `${greeting}, ${firstName}` : greeting)
  return (
    <header className={wordmark ? 'mb-3 flex flex-col gap-8' : 'mb-8'}>
      <div className='-mr-2 flex items-start justify-between gap-2'>
        <div className='flex min-w-0 flex-col gap-0.5'>
          <h1 className='min-h-8 text-2xl font-medium tracking-[-0.02em] text-[var(--text-primary)]'>
            {title}
          </h1>
          {heading === undefined && (
            <p className='text-sm text-pretty text-[var(--text-muted)]'>{HOME_DESCRIPTION}</p>
          )}
        </div>
        {action && <div className='flex shrink-0 items-center'>{action}</div>}
      </div>
      {wordmark && (
        <div className='flex h-8 items-center'>
          <SimWordmark />
        </div>
      )}
    </header>
  )
}
