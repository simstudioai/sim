'use client'

import { useEffect, useRef } from 'react'
import { Chip, useInsideModal } from '@sim/emcn'
import { RefreshCw } from '@sim/emcn/icons'
import { useLoadFailureNotices } from '@/components/resource-states/load-failure-notices'

interface ResourceLoadErrorProps {
  message: string
  onRetry: () => void
  /** The read is running again; a retry that fails raises the notice again. */
  isRetrying: boolean
  /** Paint the band in place even inside an app shell. */
  inline?: boolean
}

/**
 * The one load-failure state. Inside an app shell it raises a persistent notification with
 * `Try again` and paints nothing; in a dialog, outside a shell, or with `inline`, it paints the
 * reason in error ink on a 10% error tint with the retry on the right.
 */
export function ResourceLoadError({
  message,
  onRetry,
  isRetrying,
  inline = false,
}: ResourceLoadErrorProps) {
  const notices = useLoadFailureNotices()
  const insideModal = useInsideModal()
  const sink = inline || insideModal ? null : notices
  const onRetryRef = useRef(onRetry)

  useEffect(() => {
    onRetryRef.current = onRetry
  }, [onRetry])

  useEffect(() => {
    if (!sink) return
    return sink.raise(message, () => onRetryRef.current())
  }, [sink, message])

  useEffect(() => {
    if (sink && !isRetrying) sink.restore(message)
  }, [sink, message, isRetrying])

  if (sink) return null

  return (
    <div className='flex w-full items-center justify-between gap-2 rounded-md bg-error-tint p-2 text-sm text-[var(--text-error)]'>
      <span role='alert'>{message}</span>
      <Chip leftIcon={RefreshCw} disabled={isRetrying} onClick={onRetry}>
        {isRetrying ? 'Retrying…' : 'Try again'}
      </Chip>
    </div>
  )
}
