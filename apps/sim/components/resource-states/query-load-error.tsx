'use client'

import { ResourceLoadError } from '@/components/resource-states/resource-load-error'
import { getUserFacingErrorMessage } from '@/lib/api/client/errors'

/** The parts of a read {@link QueryLoadError} reports: a React Query result fits as is. */
export interface LoadErrorQuery {
  error: unknown
  isFetching: boolean
  refetch: () => unknown
}

interface QueryLoadErrorProps {
  query: LoadErrorQuery
  /** Shown when the error carries no message written for people (see `getUserFacingErrorMessage`). */
  fallback: string
  /** Paint the band in place even inside an app shell. */
  inline?: boolean
}

/**
 * A failed read's load notice: the {@link ResourceLoadError} for `query`, retried by refetching
 * it. Render it whenever the read failed; while the retry runs the same notice stays up.
 */
export function QueryLoadError({ query, fallback, inline }: QueryLoadErrorProps) {
  return (
    <ResourceLoadError
      message={getUserFacingErrorMessage(query.error, fallback)}
      isRetrying={query.isFetching}
      onRetry={() => void query.refetch()}
      inline={inline}
    />
  )
}
