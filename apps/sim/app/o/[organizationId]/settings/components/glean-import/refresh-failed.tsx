import { ResourceLoadError } from '@/components/resource-states'
import { readableData } from '@/lib/api/client/errors'

interface RefreshFailedProps {
  queries: {
    data: unknown
    error: unknown
    isError: boolean
    isFetching: boolean
    refetch: () => Promise<unknown>
  }[]
}

/**
 * Says that what is shown was loaded earlier and could not be brought up to date. Trying again also
 * covers what has nothing to show yet, which then needs no message of its own.
 */
export function RefreshFailed({ queries }: RefreshFailedProps) {
  const failed = queries.filter(({ isError }) => isError)
  if (!failed.some((query) => readableData(query) != null)) return null
  return (
    <ResourceLoadError
      message="Couldn't refresh Glean import. What's shown may be out of date"
      isRetrying={failed.some(({ isFetching }) => isFetching)}
      onRetry={() => {
        for (const query of failed) void query.refetch()
      }}
    />
  )
}
