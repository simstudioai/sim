'use client'

import { useEffect, useState } from 'react'
import { createLogger } from '@sim/logger'
import { BLOCK_OPERATIONS, BLOCKS_OPERATIONS } from '@sim/realtime-protocol/constants'
import { slugify } from '@sim/utils/string'
import { useQueryClient } from '@tanstack/react-query'
import { subscribeToDraftChanges } from '@/components/workflow-editor/components/panel/components/deploy/hooks/use-draft-workflow-state'
import { DOCS_URL } from '@/lib/help-links'
import { toast } from '@/lib/toast/sink'
import { loadImportExport } from '@/lib/workflows/operations/load-import-export'
import {
  fetchWorkflowSourceText,
  useWorkflowSourceText,
  workflowSourceKeys,
} from '@/hooks/queries/workflow-source'
import { useOperationQueueStore } from '@/stores/operation-queue/store'
import type { QueuedOperation } from '@/stores/operation-queue/types'

const logger = createLogger('WorkflowCode')

/** Quiet period after the last edit before the source is re-read. */
const REFRESH_DEBOUNCE_MS = 750

/** The workflows-as-code guide the Code tab links to. */
export const WORKFLOW_CODE_DOCS_URL = `${DOCS_URL}/workflows/code`

/** Canvas geometry operations (moves and handle orientation), which the printed source never shows. */
const GEOMETRY_OPERATIONS: ReadonlySet<string> = new Set([
  BLOCK_OPERATIONS.UPDATE_POSITION,
  BLOCKS_OPERATIONS.BATCH_UPDATE_POSITIONS,
  BLOCK_OPERATIONS.TOGGLE_HANDLES,
  BLOCKS_OPERATIONS.BATCH_TOGGLE_HANDLES,
])

/**
 * Re-reads the source once the draft settles: after the graph, a field value, variables or a
 * queued operation changed something the source prints, and no local operation is still waiting
 * to persist. Canvas geometry (drags, measured heights) never prints, so it never schedules a read.
 * Remote edits arrive as store writes, not operations: a `workflow-updated` reloads the workflow
 * store, and a collaborator's field edit writes only the subblock store, so each store is watched.
 * It keeps running while the tab is hidden: invalidating a disabled query only marks it stale, so
 * the next open refetches. A copy cached before it started (a "Download as code" read, or a read
 * of this workflow before switching away) may predate an edit it never saw, so it is revalidated.
 */
function useRefreshWhenDraftSettles(workflowId: string) {
  const queryClient = useQueryClient()

  useEffect(() => {
    const queryKey = workflowSourceKeys.detail(workflowId)
    const cached = queryClient.getQueryState(queryKey)
    if (cached?.data !== undefined && cached.fetchStatus === 'idle') {
      void queryClient.invalidateQueries({ queryKey })
    }
    let timer: ReturnType<typeof setTimeout> | undefined
    const isPrintable = (operation: QueuedOperation) =>
      operation.workflowId === workflowId && !GEOMETRY_OPERATIONS.has(operation.operation.operation)
    /**
     * Something the source prints changed since the last read was scheduled. An edit still queued
     * when the tab opens counts: the first read can land before it persists.
     */
    let dirty = useOperationQueueStore.getState().operations.some(isPrintable)
    const schedule = () => {
      clearTimeout(timer)
      timer = setTimeout(() => {
        if (!dirty || useOperationQueueStore.getState().hasPendingOperations(workflowId)) return
        dirty = false
        void queryClient.invalidateQueries({ queryKey })
      }, REFRESH_DEBOUNCE_MS)
    }
    const markDirty = () => {
      dirty = true
      schedule()
    }
    const unsubscribeDraft = subscribeToDraftChanges(workflowId, markDirty)
    const unsubscribeQueue = useOperationQueueStore.subscribe((state, previous) => {
      if (state.operations === previous.operations) return
      const queued = new Set(previous.operations.map((operation) => operation.id))
      const printable = state.operations.some(
        (operation) => !queued.has(operation.id) && isPrintable(operation)
      )
      if (printable) markDirty()
      else if (dirty) schedule()
    })
    return () => {
      clearTimeout(timer)
      // Leaving inside the debounce would keep a fresh-looking pre-edit copy in the cache.
      if (dirty) void queryClient.invalidateQueries({ queryKey })
      unsubscribeDraft()
      unsubscribeQueue()
    }
  }, [workflowId, queryClient])
}

/**
 * The workflow's draft printed as one TypeScript file, function code inline, kept in step with the
 * draft. It reads only while `isActive`, and refreshes from mount on, so a hidden tab that was opened
 * once is current the next time it shows.
 */
export function useWorkflowCode(workflowId: string, isActive: boolean) {
  useRefreshWhenDraftSettles(workflowId)
  return useWorkflowSourceText(workflowId, { enabled: isActive })
}

/**
 * The CLI command that writes this workflow's source into a local directory named after it, so the
 * directory is shell-safe.
 */
export function workflowCodeCliCommand(workflowId: string, workflowName: string): string {
  return `sim workflows source get ${workflowId} --dir ./${slugify(workflowName) || 'workflow'}`
}

/**
 * Downloads a workflow's draft as the TypeScript the Code tab shows. The read revalidates any copy
 * the tab cached, so an edit made since is never missed; the file is named as Export names its JSON.
 */
export function useDownloadWorkflowCode() {
  const queryClient = useQueryClient()
  const [isDownloading, setIsDownloading] = useState(false)

  const downloadWorkflowCode = async (workflow: { id: string; name: string }) => {
    if (isDownloading) return
    setIsDownloading(true)
    try {
      const [text, { downloadFile, sanitizePathSegment }] = await Promise.all([
        fetchWorkflowSourceText(queryClient, workflow.id),
        loadImportExport(),
      ])
      downloadFile(text, `${sanitizePathSegment(workflow.name)}.ts`, 'text/typescript')
    } catch (error) {
      logger.error('Failed to download workflow code', { workflowId: workflow.id, error })
      toast.error('Failed to download code')
    } finally {
      setIsDownloading(false)
    }
  }

  return { isDownloading, downloadWorkflowCode }
}
