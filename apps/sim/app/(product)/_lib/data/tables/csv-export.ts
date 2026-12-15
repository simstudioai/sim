'use client'

import { useEffect, useState } from 'react'
import { captureClientEvent } from '@/lib/posthog/client'
import { toast } from '@/lib/toast/sink'
import {
  consumeInitiatedExport,
  downloadExportResult,
  useExportTable,
  useWorkspaceExportJobs,
} from '@/hooks/queries/tables'

const DOWNLOAD_FAILED = 'The export finished, but the download failed. Export again to retry'

async function download(workspaceId: string, exportId: string) {
  try {
    await downloadExportResult(workspaceId, exportId)
  } catch {
    toast.error(DOWNLOAD_FAILED)
  }
}

/**
 * Exports a table as CSV from any Tables page. A small export downloads at once. A large one runs
 * in the background: this polls the workspace's export jobs until each export it started settles,
 * then downloads it, so the file arrives whether or not the table's event stream is open. The
 * stream and this hook share the one-shot initiated mark, so a file never downloads twice.
 */
export function useTableCsvExport(workspaceId: string) {
  const exportTable = useExportTable(workspaceId)
  const [waitingIds, setWaitingIds] = useState<readonly string[]>([])
  const { data: jobs } = useWorkspaceExportJobs(waitingIds.length > 0 ? workspaceId : undefined)

  useEffect(() => {
    if (!jobs || waitingIds.length === 0) return
    const settled = jobs.filter((job) => waitingIds.includes(job.jobId) && job.status !== 'running')
    if (settled.length === 0) return
    for (const job of settled) {
      if (!consumeInitiatedExport(job.jobId)) continue
      if (job.status === 'ready') void download(workspaceId, job.jobId)
      else if (job.status === 'failed') toast.error(job.error ?? 'Export failed')
    }
    const settledIds = new Set(settled.map((job) => job.jobId))
    setWaitingIds((ids) => ids.filter((id) => !settledIds.has(id)))
  }, [jobs, waitingIds, workspaceId])

  return {
    /** Each call settles on its own, so a second export never drops the first one's result. */
    async exportCsv(tableId: string) {
      // The mutation's own onError already reported a failure.
      const exported = await exportTable.mutateAsync({ tableId }).catch(() => null)
      if (!exported) return
      captureClientEvent('table_exported', { table_id: tableId, workspace_id: workspaceId })
      if (exported.status === 'completed') return download(workspaceId, exported.id)
      setWaitingIds((ids) => [...ids, exported.id])
      toast.success('Export started. The download will begin when it finishes')
    },
  }
}
