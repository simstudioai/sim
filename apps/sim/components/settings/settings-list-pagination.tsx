'use client'

import { useCallback } from 'react'
import { Chip, Spinner } from '@sim/emcn'
import { ResourceLoadError } from '@/components/resource-states'
import { getUserFacingErrorMessage } from '@/lib/api/client/errors'
import { useLoadMoreSentinel } from '@/hooks/use-load-more-sentinel'

interface SettingsListPaginationProps {
  hasNextPage: boolean
  isFetchingNextPage: boolean
  isFetchNextPageError: boolean
  error: Error | null
  fetchNextPage: () => Promise<unknown>
  /** Shown when the next page fails to load, beside a retry. */
  fallback: string
}

/**
 * The end of a cursor-paginated list: loads the next page as it scrolls near, on a spinner, with
 * the error and a retry when a page fails (and no automatic retry until it scrolls back into view).
 * `Load more` stays for keyboard and screen-reader users, shown only while focused.
 */
export function SettingsListPagination({
  hasNextPage,
  isFetchingNextPage,
  isFetchNextPageError,
  error,
  fetchNextPage,
  fallback,
}: SettingsListPaginationProps) {
  const loadNextPage = useCallback(() => void fetchNextPage(), [fetchNextPage])
  const sentinelRef = useLoadMoreSentinel({
    onLoadMore: loadNextPage,
    enabled: hasNextPage && !isFetchingNextPage,
    waitForReentry: isFetchNextPageError,
  })
  if (!hasNextPage && !isFetchNextPageError) return null
  return (
    <div ref={sentinelRef}>
      {isFetchNextPageError ? (
        <ResourceLoadError
          message={getUserFacingErrorMessage(error, fallback)}
          isRetrying={isFetchingNextPage}
          onRetry={loadNextPage}
          inline
        />
      ) : (
        <>
          {isFetchingNextPage && (
            <div role='status' className='flex h-7.5 items-center'>
              <Spinner />
              <span className='sr-only'>Loading more</span>
            </div>
          )}
          {/* Stays mounted while the page loads, so a keyboard user's focus survives the press. */}
          <div className='sr-only focus-within:not-sr-only'>
            <Chip
              aria-busy={isFetchingNextPage}
              onClick={isFetchingNextPage ? undefined : loadNextPage}
            >
              Load more
            </Chip>
          </div>
        </>
      )}
    </div>
  )
}
