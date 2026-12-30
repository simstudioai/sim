import { EmptyState, type EmptyStateProps } from '@/components/empty-state/empty-state'
import { isApiClientError } from '@/lib/api/client/errors'

interface MeetingUnavailableProps {
  /** The refused read's error: a 404 is a meeting that isn't there. */
  error: unknown
  /** Whether the meeting had loaded before the refusal: access was lost while it was open. */
  wasOpen: boolean
  inset: EmptyStateProps['inset']
}

/** A meeting the server refused, on its page and in its live window alike. */
export function MeetingUnavailable({ error, wasOpen, inset }: MeetingUnavailableProps) {
  return (
    <EmptyState
      inset={inset}
      title={
        wasOpen
          ? 'You no longer have access to this meeting'
          : isApiClientError(error) && error.status === 404
            ? 'Meeting not found'
            : 'This meeting is unavailable'
      }
      description='It may have been deleted, or its owner stopped sharing it'
    />
  )
}
