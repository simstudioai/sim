import { useEffect, useState } from 'react'
import type { DesktopPreferences } from '@sim/desktop-bridge'
import { usePathname, useRouter } from 'next/navigation'
import { getDesktopBridge } from '@/lib/desktop'

/**
 * The desktop app's preferences for a desktop-only settings page. Outside the desktop app it
 * sends the page to General, which sits beside every desktop section. The result fits
 * `QueryLoadError`: render it on `error`, and Try again re-reads through `refetch`.
 */
export function useDesktopPreferences() {
  const pathname = usePathname()
  const router = useRouter()
  const [preferences, setPreferences] = useState<DesktopPreferences | null>(null)
  /** A flag, not the IPC error: its text is the bridge's, never written for people. */
  const [error, setError] = useState(false)
  const [isFetching, setIsFetching] = useState(true)
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    const bridge = getDesktopBridge()
    if (!bridge) {
      router.replace(pathname.replace(/\/[^/]+$/, '/general'))
      return
    }
    let cancelled = false
    bridge.settings
      .getPreferences()
      .then((next) => {
        if (cancelled) return
        setPreferences(next)
        setError(false)
      })
      .catch(() => {
        if (!cancelled) setError(true)
      })
      .finally(() => {
        if (!cancelled) setIsFetching(false)
      })
    const unsubscribe = bridge.settings.onFullFileAccessChanged?.(setPreferences)
    return () => {
      cancelled = true
      unsubscribe?.()
    }
  }, [router, pathname, attempt])

  const refetch = () => {
    setIsFetching(true)
    setAttempt((current) => current + 1)
  }

  return { preferences, setPreferences, error, isFetching, refetch }
}
