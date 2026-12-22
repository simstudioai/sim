import { Chip } from '@sim/emcn'

interface ResourceLoadErrorProps {
  message: string
  onRetry: () => void
  isRetrying?: boolean
}

/**
 * The one load-failure notice: the reason in error ink on a 10% error tint, with a retry on the
 * right. Every list, table and page that failed to read shows this, settings included.
 */
export function ResourceLoadError({
  message,
  onRetry,
  isRetrying = false,
}: ResourceLoadErrorProps) {
  return (
    <div className='flex items-center justify-between gap-2 rounded-md bg-[color-mix(in_srgb,var(--text-error)_10%,transparent)] p-2 text-sm text-[var(--text-error)]'>
      <span role='alert'>{message}</span>
      <Chip disabled={isRetrying} onClick={onRetry}>
        {isRetrying ? 'Retrying…' : 'Try again'}
      </Chip>
    </div>
  )
}
