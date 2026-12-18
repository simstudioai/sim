'use client'

import { lazy, Suspense } from 'react'
import { toError } from '@sim/utils/errors'
import {
  SnapshotBoundary,
  SnapshotLoadFailure,
  SnapshotModalFallback,
} from '@/app/workspace/[workspaceId]/logs/components/log-details/components/execution-snapshot/snapshot-boundary'
import { refetchWhileRunning, useFullLogDetail } from '@/hooks/queries/logs'

/**
 * Lazy per the code-splitting rule in `sim-imports.md`: the snapshot renders the workflow
 * preview canvas, whose graph is ~7.6 MB of source, and a preview opens only on request.
 */
const ExecutionSnapshot = lazy(() =>
  import(
    '@/app/workspace/[workspaceId]/logs/components/log-details/components/execution-snapshot/execution-snapshot'
  ).then((m) => ({ default: m.ExecutionSnapshot }))
)

interface RunPreviewProps {
  logId: string
  workspaceId: string
  onClose: () => void
}

/**
 * A run's snapshot opened from the logs list, read with its trace span content. Loaded data stays
 * on screen through a failed background poll; only a read that never loaded closes the preview.
 */
export function RunPreview({ logId, workspaceId, onClose }: RunPreviewProps) {
  const detail = useFullLogDetail(logId, workspaceId, { refetchInterval: refetchWhileRunning })

  return (
    <SnapshotBoundary key={logId} isOpen onLoadError={onClose}>
      <Suspense fallback={<SnapshotModalFallback isOpen onClose={onClose} />}>
        {detail.data?.executionId ? (
          <ExecutionSnapshot
            executionId={detail.data.executionId}
            traceSpans={detail.data.executionData?.traceSpans}
            isModal
            isOpen
            onClose={onClose}
          />
        ) : detail.error ? (
          <SnapshotLoadFailure error={toError(detail.error)} />
        ) : (
          <SnapshotModalFallback isOpen onClose={onClose} />
        )}
      </Suspense>
    </SnapshotBoundary>
  )
}
