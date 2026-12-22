'use client'

import { useCallback, useEffect, useRef } from 'react'
import { useRouter } from 'next/navigation'
import { toast } from '@/lib/toast/sink'
import type { WorkspaceFileRecord } from '@/lib/uploads/contexts/workspace'
import { useImportFileAsTable } from '@/hooks/queries/tables'
import { usePermissionConfig } from '@/hooks/use-permission-config'

export type CsvImportFileDescriptor = Pick<WorkspaceFileRecord, 'id' | 'name'>

/**
 * Wires the "Import as a table" affordance for a capped CSV preview. When the preview stops
 * early (`shownRows` is the number of rows it shows, or `null` when it shows the whole file),
 * raises a one-time warning toast whose action kicks off a background import of the existing
 * workspace file — no re-upload, source preserved — and navigates to the new table.
 */
export function useCsvTruncationImport(
  workspaceId: string,
  file: CsvImportFileDescriptor,
  shownRows: number | null,
  readOnly = false
) {
  const router = useRouter()
  const { isCapabilityAllowed } = usePermissionConfig()
  const canImport = isCapabilityAllowed('tables.create')
  const importFile = useImportFileAsTable()

  // Guards against a double-tap on the toast action kicking off two parallel imports of the same
  // file. Reset once the kickoff settles so a failed import can be retried.
  const importingRef = useRef(false)

  const importAsTable = useCallback(() => {
    if (importingRef.current) return
    importingRef.current = true
    toast.success(`Importing "${file.name}" as a table`, {
      description: 'This runs in the background.',
      action: {
        label: 'View tables',
        onClick: () => router.push(`/workspace/${workspaceId}/tables`),
      },
    })
    importFile.mutate(
      { workspaceId, fileId: file.id, fileName: file.name },
      {
        onSettled: () => {
          importingRef.current = false
        },
      }
    )
    // importFile.mutate and router are stable references
  }, [workspaceId, file.id, file.name])

  // Surface the cap as a warning toast with an import action, once per file: its key changes on every save.
  const notifiedIdRef = useRef<string | null>(null)
  useEffect(() => {
    if (readOnly || shownRows === null || notifiedIdRef.current === file.id) return
    notifiedIdRef.current = file.id
    toast.warning(`Showing the first ${shownRows.toLocaleString()} rows`, {
      ...(canImport && {
        description: 'Import this file as a table to view all of its rows.',
        action: { label: 'Import as a table', onClick: importAsTable },
      }),
    })
  }, [readOnly, shownRows, file.id, canImport, importAsTable])
}
