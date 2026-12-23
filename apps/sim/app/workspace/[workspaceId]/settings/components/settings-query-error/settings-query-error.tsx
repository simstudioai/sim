import { ResourceLoadError } from '@/components/resource-states'
import { getUserFacingErrorMessage } from '@/lib/api/client/errors'

interface SettingsQueryErrorStateProps {
  error: unknown
  fallback: string
  isRetrying: boolean
  onRetry: () => void
  inline?: boolean
}

/** A settings surface's failed read, with its retry (see `ResourceLoadError`). */
export function SettingsQueryErrorState({
  error,
  fallback,
  isRetrying,
  onRetry,
  inline,
}: SettingsQueryErrorStateProps) {
  return (
    <ResourceLoadError
      message={getUserFacingErrorMessage(error, fallback)}
      isRetrying={isRetrying}
      onRetry={onRetry}
      inline={inline}
    />
  )
}
