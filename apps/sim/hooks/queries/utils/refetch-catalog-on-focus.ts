import type { Query } from '@tanstack/react-query'
import { isDesktopApp } from '@/lib/desktop'

/** How old a catalog must be before focusing the desktop window refreshes it. */
const CATALOG_FOCUS_REFETCH_MS = 60 * 60 * 1000

/**
 * `refetchOnWindowFocus` for a list that rarely changes, such as a provider's models. The desktop
 * app refetches every stale query whenever its window regains focus, and these go stale within
 * minutes. They still refresh on focus once an hour, since a desktop window can stay open for days,
 * and at once when a change invalidated the list and its refetch failed.
 */
export function refetchCatalogOnFocus({ state }: Pick<Query, 'state'>): boolean {
  return (
    isDesktopApp() &&
    (state.isInvalidated || Date.now() - state.dataUpdatedAt >= CATALOG_FOCUS_REFETCH_MS)
  )
}
