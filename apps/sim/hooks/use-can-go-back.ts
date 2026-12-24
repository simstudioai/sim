'use client'

import { useSyncExternalStore } from 'react'

/** Chromium's Navigation API slice (absent from TS lib.dom). */
type NavigationHistory = { canGoBack: boolean }

const subscribe = () => () => {}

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
  return useSyncExternalStore(subscribe, readCanGoBack, () => false)
}
