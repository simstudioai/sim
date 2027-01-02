'use client'

import { useQuery } from '@tanstack/react-query'
import { getDesktopBridge } from '@/lib/desktop'

/** Always re-read on mount: the shell answers from memory. */
const DESKTOP_RECENT_SITES_STALE_TIME = 0

const desktopRecentSiteKeys = {
  all: ['desktop-recent-sites'] as const,
}

async function fetchRecentSites() {
  return (await getDesktopBridge()?.browserAgent.getRecentSites?.())?.sites ?? []
}

/**
 * The sites the desktop app's built-in browser visited last, newest first. Empty outside the desktop
 * app, in a shell that predates the read, and while the built-in browser is switched off. Read again
 * on every mount: the shell answers from memory.
 */
export function useDesktopRecentSites() {
  const getRecentSites = getDesktopBridge()?.browserAgent.getRecentSites
  return useQuery({
    queryKey: desktopRecentSiteKeys.all,
    queryFn: fetchRecentSites,
    enabled: Boolean(getRecentSites),
    staleTime: DESKTOP_RECENT_SITES_STALE_TIME,
  })
}
