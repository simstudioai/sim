'use client'

import type { ReactNode } from 'react'
import { cn, pageHeadingClassName } from '@sim/emcn'
import { greetingAt } from '@/components/home/greeting'
import { useHydrated } from '@/hooks/use-hydrated'

interface HomeHeaderProps {
  /** Replaces the time-of-day greeting, as on Search and in plan mode. */
  heading?: string
  firstName?: string
  /**
   * The viewer's hour as the server read it from their time zone cookie; null when unknown. Only
   * workspace Home passes it: the organization view renders a fallback until hydration, so its
   * greeting always comes from the browser.
   */
  initialHour?: number | null
  /** One control on the greeting's right, such as Customize Home. */
  action?: ReactNode
}

/**
 * Home's page header: a greeting in the browser's local time, or a fixed heading. The server
 * greets from `initialHour`; without one the greeting waits for hydration and its line holds its
 * height meanwhile. Hydration switches to the browser's own hour without a mismatch.
 */
export function HomeHeader({ heading, firstName, initialHour, action }: HomeHeaderProps) {
  const hour = useHydrated() ? new Date().getHours() : initialHour
  const greeting = hour == null ? '' : greetingAt(hour)
  const title = heading ?? (greeting && firstName ? `${greeting}, ${firstName}` : greeting)
  return (
    <header className='mb-7 flex items-start justify-between gap-2'>
      <h1 className={cn(pageHeadingClassName, 'min-h-8 min-w-0')}>{title}</h1>
      {/* Centres the action on the greeting's first line whatever its own height. */}
      {action && <div className='flex h-8 shrink-0 items-center'>{action}</div>}
    </header>
  )
}
