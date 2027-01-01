'use client'

import { createContext, type ReactNode, useContext, useState } from 'react'
import { toast } from '@sim/emcn'
import { RefreshCw } from '@sim/emcn/icons'

interface LoadFailureNoticesValue {
  /** Raises the notice for `message`, or joins the one already up; the returned call leaves it. */
  raise: (message: string, retry: () => void) => () => void
  /** Shows the notice for `message` again when `Try again` took it down and the read still fails. */
  restore: (message: string) => void
}

const LoadFailureNoticesContext = createContext<LoadFailureNoticesValue | null>(null)

/** The shell's load-failure sink, or `null` outside an app shell. */
export function useLoadFailureNotices(): LoadFailureNoticesValue | null {
  return useContext(LoadFailureNoticesContext)
}

interface Notice {
  raisers: Set<{ retry: () => void }>
  showing: boolean
}

function createLoadFailureNotices(): LoadFailureNoticesValue {
  const notices = new Map<string, Notice>()

  const show = (message: string, notice: Notice) => {
    notice.showing = true
    toast.error(message, {
      id: `load-failure:${message}`,
      duration: 0,
      dismissible: false,
      persistAcrossRoutes: true,
      action: {
        label: 'Try again',
        icon: RefreshCw,
        onClick: () => {
          notice.showing = false
          for (const { retry } of notice.raisers) retry()
        },
      },
      onDismiss: () => {
        notice.showing = false
      },
    })
  }

  return {
    raise(message, retry) {
      const raiser = { retry }
      const notice = notices.get(message) ?? { raisers: new Set(), showing: false }
      notices.set(message, notice)
      notice.raisers.add(raiser)
      if (!notice.showing) show(message, notice)
      return () => {
        notice.raisers.delete(raiser)
        if (notice.raisers.size > 0) return
        notices.delete(message)
        toast.dismiss(`load-failure:${message}`)
      }
    },
    restore(message) {
      const notice = notices.get(message)
      if (notice && !notice.showing) show(message, notice)
    },
  }
}

interface LoadFailureNoticesProps {
  children: ReactNode
}

/**
 * Turns every `ResourceLoadError` below it into one persistent notification per failure (keyed by
 * its message), shared by every view raising it and withdrawn when the last one recovers or
 * unmounts. A background refetch or poll that fails again leaves it in place; `Try again` takes it
 * down, and it comes back if that retry fails. It has no close button: the view behind it paints
 * nothing, so `Try again` is the only way forward. Mounted by the app shells; dialogs and pages
 * outside a shell keep the inline band.
 */
export function LoadFailureNotices({ children }: LoadFailureNoticesProps) {
  const [notices] = useState(createLoadFailureNotices)
  return (
    <LoadFailureNoticesContext.Provider value={notices}>
      {children}
    </LoadFailureNoticesContext.Provider>
  )
}
