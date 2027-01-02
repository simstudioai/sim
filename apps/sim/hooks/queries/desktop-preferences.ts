'use client'

import { useCallback, useEffect } from 'react'
import type { DesktopPreferences } from '@sim/desktop-bridge'
import { useQuery, useQueryClient } from '@tanstack/react-query'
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
 * The desktop app's preferences, kept current when the shell changes full file access. Outside
 * the desktop app it stays idle.
 */
export function useDesktopPreferences() {
  const queryClient = useQueryClient()

  useEffect(
    () =>
      getDesktopBridge()?.settings.onFullFileAccessChanged?.((next) =>
        queryClient.setQueryData(desktopPreferenceKeys.all, next)
      ),
    [queryClient]
  )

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
