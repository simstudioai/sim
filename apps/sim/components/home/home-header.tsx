'use client'

import type { ReactNode } from 'react'
import { cn, pageHeadingClassName } from '@sim/emcn'
import { useHydrated } from '@/hooks/use-hydrated'

function greetingAt(hour: number): string {
  if (hour < 12) return 'Good morning'
  return hour < 18 ? 'Good afternoon' : 'Good evening'
}

interface HomeHeaderProps {
  /** Replaces the time-of-day greeting, as on Search and in plan mode. */
  heading?: string
  firstName?: string
  /** One control on the greeting's right, such as Customize Home. */
  action?: ReactNode
}

/**
 * Home's page header: a greeting in the browser's local time, or a fixed heading. The greeting
 * waits for hydration, since the server cannot know the viewer's hour; its line holds its height
 * meanwhile.
 */
export function HomeHeader({ heading, firstName, action }: HomeHeaderProps) {
  const hydrated = useHydrated()
  const greeting = hydrated ? greetingAt(new Date().getHours()) : ''
  const title = heading ?? (greeting && firstName ? `${greeting}, ${firstName}` : greeting)
  return (
    <header className='mb-7 flex items-start justify-between gap-2'>
      <h1 className={cn(pageHeadingClassName, 'min-h-8 min-w-0')}>{title}</h1>
      {/* The `⋯` overhangs the content edge by its glyph's 5px inset, so the glyph sits on the edge
          the rows below end on, and centres on the greeting's first line whatever its own height. */}
      {action && <div className='-mr-1.25 flex h-8 shrink-0 items-center'>{action}</div>}
    </header>
  )
}
