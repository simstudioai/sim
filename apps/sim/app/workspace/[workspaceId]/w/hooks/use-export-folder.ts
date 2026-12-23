import { useCallback, useMemo, useState } from 'react'
import { toast } from '@sim/emcn'
import { createLogger } from '@sim/logger'
import { getUserFacingErrorMessage } from '@/lib/api/client/errors'
import {
  collectSelectedFolders,
  collectWorkflowsInFolder,
  getChildFolders,
  getFolderById,
} from '@/lib/folders/tree'
import { loadImportExport } from '@/lib/workflows/operations/load-import-export'
import { toastFailedItems } from '@/app/workspace/[workspaceId]/w/hooks/toast-failed-items'
import { useFolderMap } from '@/hooks/queries/folders'
import { useWorkflowMap } from '@/hooks/queries/workflows'
import { useFolderStore } from '@/stores/folders/store'

const logger = createLogger('useExportFolder')

interface UseExportFolderProps {
  /**
   * Active workspace id
   */
  workspaceId: string | undefined
  /**
   * The folder ID to export
   */
  folderId: string
  /**
   * Optional callback after successful export
   */
  onSuccess?: () => void
}

/**
 * Hook for managing folder export to ZIP.
 */
export function useExportFolder({ workspaceId, folderId, onSuccess }: UseExportFolderProps) {
  const { data: workflows = {} } = useWorkflowMap(workspaceId)
  const { data: folders = {} } = useFolderMap(workspaceId)
  const [isExporting, setIsExporting] = useState(false)

  const hasWorkflows = useMemo(() => {
    if (!folderId) return false
    return (
      collectWorkflowsInFolder(folderId, Object.values(workflows), Object.values(folders)).length >
      0
    )
  }, [folderId, workflows, folders])

  const handleExportFolder = useCallback(async () => {
    if (isExporting || !folderId) {
      return
    }

    setIsExporting(true)
    try {
      const { downloadFile, exportFolderToZip, fetchWorkflowsForExport, sanitizePathSegment } =
        await loadImportExport()
      const folder = getFolderById(folders, folderId)

      if (!folder) {
        logger.warn('Folder not found for export', { folderId })
        return
      }

      const workflowsToExport = collectWorkflowsInFolder(
        folderId,
        Object.values(workflows),
        Object.values(folders)
      )

      if (workflowsToExport.length === 0) {
        logger.warn('No workflows found in folder to export', { folderId, folderName: folder.name })
        return
      }

      const subfolders = collectSelectedFolders(
        getChildFolders(folders, folderId).map((child) => child.id),
        folders
      )

      logger.info('Starting folder export', {
        folderId,
        folderName: folder.name,
        workflowCount: workflowsToExport.length,
        subfolderCount: subfolders.length,
      })

      const { exported, failed } = await fetchWorkflowsForExport(
        workflowsToExport.map(({ id, folderId: parentId }) => ({
          id,
          name: workflows[id].name,
          description: workflows[id].description,
          folderId: parentId === folderId ? null : parentId,
        }))
      )

      const zipBlob = await exportFolderToZip(folder.name, exported, subfolders, (failure) =>
        failed.push(failure)
      )
      toastFailedItems('export', failed, workflowsToExport.length)
      if (failed.length === workflowsToExport.length) return

      downloadFile(zipBlob, `${sanitizePathSegment(folder.name)}-export.zip`, 'application/zip')

      const { clearSelection } = useFolderStore.getState()
      clearSelection()

      logger.info('Folder exported successfully', {
        folderId,
        folderName: folder.name,
        workflowCount: workflowsToExport.length - failed.length,
        subfolderCount: subfolders.length,
      })

      onSuccess?.()
    } catch (error) {
      logger.error('Error exporting folder:', { error })
      toast.error("Couldn't export", {
        description: getUserFacingErrorMessage(error, ''),
      })
    } finally {
      setIsExporting(false)
    }
  }, [folderId, isExporting, workflows, folders, onSuccess])

  return {
    isExporting,
    hasWorkflows,
    handleExportFolder,
  }
}
