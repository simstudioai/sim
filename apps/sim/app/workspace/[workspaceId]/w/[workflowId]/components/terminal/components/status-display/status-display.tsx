'use client'

import { memo } from 'react'
import { StatusText } from '@/app/workspace/[workspaceId]/components/resource/components/status-text'

/**
 * Props for StatusDisplay component
 */
export interface StatusDisplayProps {
  isRunning: boolean
  isCanceled: boolean
  formattedDuration: string
}

/**
 * Reusable status display for terminal rows.
 * Shows Running in the shared active ink, 'canceled' text, or formatted duration.
 */
export const StatusDisplay = memo(function StatusDisplay({
  isRunning,
  isCanceled,
  formattedDuration,
}: StatusDisplayProps) {
  if (isRunning) {
    return <StatusText tone='active'>Running</StatusText>
  }
  if (isCanceled) {
    return <>canceled</>
  }
  return <>{formattedDuration}</>
})
