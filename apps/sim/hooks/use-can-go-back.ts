'use client'

import { useHydrated } from '@/hooks/use-hydrated'

/** Chromium's Navigation API slice (absent from TS lib.dom). */
type NavigationHistory = { canGoBack: boolean }

function readCanGoBack() {
  const navigation = (window as { navigation?: NavigationHistory }).navigation
  if (navigation) return navigation.canGoBack
  return document.referrer.startsWith(`${window.location.origin}/`)
}

/**
 * Whether the browser's Back stays on this site: there is an entry before this one from the same
 * origin. Reads the Navigation API where there is one, else whether the page was reached from this
 * origin. False on the server, so a Back button never shows on a page opened directly.
 */
export function useCanGoBack(): boolean {
  return useHydrated() && readCanGoBack()
}
