'use client'

import { ResourceLoadError } from '@/components/resource-states'
import { getUserFacingErrorMessage } from '@/lib/api/client/errors'

/** The folder read behind a foldered list, as {@link FoldersLoadError} reads it. */
export interface FoldersRead {
  error: unknown
  isFetching: boolean
  refetch: () => unknown
}

interface FoldersLoadErrorProps {
  read: FoldersRead
}

/**
 * A failed folder read on a foldered list: without its folders every item filed in one is hidden,
 * so the failure raises the load notice beside the list's own.
 */
export function FoldersLoadError({ read }: FoldersLoadErrorProps) {
  if (!read.error) return null
  return (
    <ResourceLoadError
      message={getUserFacingErrorMessage(read.error, "Couldn't load folders")}
      isRetrying={read.isFetching}
      onRetry={() => void read.refetch()}
    />
  )
}
