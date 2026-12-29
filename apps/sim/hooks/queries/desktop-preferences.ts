'use client'

import { useCallback, useEffect } from 'react'
import type { DesktopPreferences } from '@sim/desktop-bridge'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { usePathname, useRouter } from 'next/navigation'
import { getDesktopBridge } from '@/lib/desktop'

const desktopPreferenceKeys = {
  all: ['desktop-preferences'] as const,
}

/** Always re-read on mount: the shell changes these outside the settings pages and answers from memory. */
const DESKTOP_PREFERENCES_STALE_TIME = 0

async function fetchDesktopPreferences(): Promise<DesktopPreferences> {
  const bridge = getDesktopBridge()
  if (!bridge) throw new Error()
  try {
    return await bridge.settings.getPreferences()
  } catch {
    // The bridge's text is never written for people: a bare error shows the page's own fallback.
    throw new Error()
  }
}

/**
 * The desktop app's preferences for a desktop-only settings page. Outside the desktop app it
 * sends the page to General, which sits beside every desktop section.
 */
export function useDesktopPreferences() {
  const pathname = usePathname()
  const router = useRouter()
  const queryClient = useQueryClient()

  useEffect(() => {
    const bridge = getDesktopBridge()
    if (!bridge) {
      router.replace(pathname.replace(/\/[^/]+$/, '/general'))
      return
    }
    return bridge.settings.onFullFileAccessChanged?.((next) =>
      queryClient.setQueryData(desktopPreferenceKeys.all, next)
    )
  }, [router, pathname, queryClient])

  return useQuery({
    queryKey: desktopPreferenceKeys.all,
    queryFn: fetchDesktopPreferences,
    staleTime: DESKTOP_PREFERENCES_STALE_TIME,
    refetchOnWindowFocus: false,
    enabled: Boolean(getDesktopBridge()),
  })
}

/** Publishes preferences the shell returned from a write, so the page shows them without a re-read. */
export function useSetDesktopPreferences() {
  const queryClient = useQueryClient()
  return useCallback(
    (next: DesktopPreferences) => {
      queryClient.setQueryData(desktopPreferenceKeys.all, next)
    },
    [queryClient]
  )
}
