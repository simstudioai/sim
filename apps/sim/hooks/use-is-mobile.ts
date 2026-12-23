'use client'

import { useSyncExternalStore } from 'react'

const MOBILE_QUERY = '(width < 768px)'
/** Between the phone and desktop shells, where the sidebar docks off until opened. */
const TABLET_QUERY = '(768px <= width < 1024px)'

function subscribeTo(query: string) {
  return (onChange: () => void) => {
    const list = window.matchMedia(query)
    list.addEventListener('change', onChange)
    return () => list.removeEventListener('change', onChange)
  }
}

const subscribeMobile = subscribeTo(MOBILE_QUERY)
const subscribeTablet = subscribeTo(TABLET_QUERY)

/** Reads the breakpoint inside event handlers without waiting for a React render. */
export function isMobileViewport() {
  return typeof window !== 'undefined' && window.matchMedia(MOBILE_QUERY).matches
}

/** Distinguishes phone touch input from a narrow desktop window in event handlers. */
export function isTouchMobileViewport() {
  return isMobileViewport() && window.matchMedia('(pointer: coarse)').matches
}

/** Whether the window is tablet-wide (768–1023px), read inside event handlers. */
export function isTabletViewport() {
  return typeof window !== 'undefined' && window.matchMedia(TABLET_QUERY).matches
}

function getServerSnapshot() {
  return false
}

/** Matches the shared md breakpoint without changing persisted desktop layout preferences. */
export function useIsMobile() {
  return useSyncExternalStore(subscribeMobile, isMobileViewport, getServerSnapshot)
}

/**
 * Matches tablet widths (768–1023px), where the workspace shell docks the sidebar off. Touch
 * behaviour keeps reading {@link useIsMobile}.
 */
export function useIsTablet() {
  return useSyncExternalStore(subscribeTablet, isTabletViewport, getServerSnapshot)
}
