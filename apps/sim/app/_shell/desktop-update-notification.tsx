'use client'

import { useEffect } from 'react'
import { useToast } from '@sim/emcn-legacy'
import { getDesktopShellVersion, getDesktopUpdates } from '@/lib/desktop'
import { isShellOutdated } from '@/lib/desktop/min-version'
import { useDesktopUpdateState } from '@/hooks/use-desktop-update-state'

interface DesktopUpdateNotificationProps {
  [key: string]: never
}

/**
 * The offer the user last dismissed. Kept in localStorage, which every app
 * window shares and a reload keeps, so a dismissed offer stays dismissed until
 * a different version or state is offered.
 */
const DISMISSED_OFFER_KEY = 'sim:desktop-update-dismissed-offer'

function readDismissedOffer(): string | null {
  try {
    return window.localStorage.getItem(DISMISSED_OFFER_KEY)
  } catch {
    return null
  }
}

function rememberDismissedOffer(offer: string): void {
  try {
    window.localStorage.setItem(DISMISSED_OFFER_KEY, offer)
  } catch {}
}

/** Keeps optional desktop updates actionable across routes until the user dismisses the offer. */
export function DesktopUpdateNotification(_props: DesktopUpdateNotificationProps) {
  const { status, version, manual } = useDesktopUpdateState()
  const { toast, dismiss } = useToast()

  useEffect(() => {
    const updates = getDesktopUpdates()
    if (
      !updates ||
      isShellOutdated(getDesktopShellVersion()) ||
      (status !== 'available' && status !== 'ready')
    ) {
      return
    }

    const offer = `${version ?? ''}:${status}:${Boolean(manual)}`
    if (readDismissedOffer() === offer) return

    let active = true
    const id = toast({
      message:
        status === 'ready' ? 'A Sim update is ready to install' : 'A Sim update is available',
      action: {
        label: status === 'ready' ? 'Restart to update' : 'Download update',
        onClick: () => {
          if (!active) return
          if (status === 'ready' || manual) updates.install()
          else updates.check()
        },
      },
      persistAcrossRoutes: true,
      onUserDismiss: () => {
        if (active) rememberDismissedOffer(offer)
      },
    })

    return () => {
      // Ignore clicks while a withdrawn toast finishes its exit animation.
      active = false
      dismiss(id)
    }
  }, [status, version, manual, toast, dismiss])

  return null
}
