import { useCallback, useRef, useState } from 'react'
import { toast } from '@sim/emcn'
import { createLogger } from '@sim/logger'
import { getUserFacingErrorMessage } from '@/lib/api/client/errors'
import { collectSelectedFolders } from '@/lib/folders/tree'
import { loadImportExport } from '@/lib/workflows/operations/load-import-export'
import { toastFailedItems } from '@/app/workspace/[workspaceId]/w/hooks/toast-failed-items'
import { getFolderMap } from '@/hooks/queries/utils/folder-cache'
import { getWorkflows } from '@/hooks/queries/utils/workflow-cache'
import { useFolderStore } from '@/stores/folders/store'

const logger = createLogger('useExportSelection')

interface UseExportSelectionProps {
  /**
   * Active workspace id
   */
  workspaceId: string | undefined
  /**
   * Optional callback after successful export
   */
  onSuccess?: () => void
}

/**
 * Hook for managing unified export of workflows and folders.
 * Handles mixed selection by collecting all workflows from selected folders
 * and combining with directly selected workflows.
 */
export function useExportSelection({ workspaceId, onSuccess }: UseExportSelectionProps) {
  const [isExporting, setIsExporting] = useState(false)
  const onSuccessRef = useRef(onSuccess)
  onSuccessRef.current = onSuccess

  const workspaceIdRef = useRef(workspaceId)
  workspaceIdRef.current = workspaceId

  /**
   * Export all selected workflows and folders to a ZIP file.
   * - Collects workflows from selected folders recursively
   * - Deduplicates workflows that exist in both direct selection and folder contents
   * - Preserves folder structure in the export
   */
  const handleExportSelection = useCallback(
    async (workflowIds: string[], folderIds: string[]) => {
      if (isExporting) {
        return
      }

      const hasWorkflows = workflowIds.length > 0
      const hasFolders = folderIds.length > 0

      if (!hasWorkflows && !hasFolders) {
        return
      }

      setIsExporting(true)
      try {
        if (!workspaceIdRef.current) return
        const { downloadFile, exportFolderToZip, fetchWorkflowsForExport } =
          await loadImportExport()
        const folders = collectSelectedFolders(folderIds, getFolderMap(workspaceIdRef.current))
        const exportedFolderIds = new Set(folders.map((folder) => folder.id))
        const selectedWorkflowIds = new Set(workflowIds)
        const workflowsToExport = getWorkflows(workspaceIdRef.current)
          .filter(
            ({ id, folderId }) =>
              selectedWorkflowIds.has(id) || (folderId && exportedFolderIds.has(folderId))
          )
          .map(({ id, name, description, folderId }) => ({ id, name, description, folderId }))

        if (workflowsToExport.length === 0) {
          logger.warn('No workflows found to export')
          return
        }

        logger.info('Starting selection export', {
          directWorkflowCount: workflowIds.length,
          folderCount: folders.length,
          totalWorkflowCount: workflowsToExport.length,
        })

        const { exported, failed } = await fetchWorkflowsForExport(workflowsToExport)

        const exportName = `selection-export-${Date.now()}`
        const zipBlob = await exportFolderToZip(exportName, exported, folders, (failure) =>
          failed.push(failure)
        )
        toastFailedItems('export', failed, workflowsToExport.length)
        if (failed.length === workflowsToExport.length) return

        downloadFile(zipBlob, `${exportName}.zip`, 'application/zip')

        const { clearSelection, clearFolderSelection } = useFolderStore.getState()
        clearSelection()
        clearFolderSelection()

        logger.info('Selection exported successfully', {
          workflowCount: workflowsToExport.length - failed.length,
          folderCount: folders.length,
        })

        onSuccessRef.current?.()
      } catch (error) {
        logger.error('Error exporting selection:', { error })
        toast.error("Couldn't export", {
          description: getUserFacingErrorMessage(error, ''),
        })
      } finally {
        setIsExporting(false)
      }
    },
    [isExporting]
  )

  return {
    isExporting,
    handleExportSelection,
  }
}
