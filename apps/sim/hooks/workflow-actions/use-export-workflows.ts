import { useRef, useState } from 'react'
import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { collectSelectedFolders } from '@/lib/folders/tree'
import { captureEvent } from '@/lib/posthog/client'
import { toast } from '@/lib/toast/sink'
import { loadImportExport } from '@/lib/workflows/operations/load-import-export'
import { getFolderMap } from '@/hooks/queries/utils/folder-cache'
import { getWorkflows } from '@/hooks/queries/utils/workflow-cache'
import { usePostHog } from '@/hooks/use-posthog'
import { toastFailedItems } from '@/hooks/workflow-actions/toast-failed-items'

const logger = createLogger('useExportWorkflows')

/**
 * The one workflow export. One workflow downloads as `<name>.json`. Anything else is one ZIP that
 * keeps the folder structure: a single folder as `<folder>-export.zip` with paths relative to it,
 * any other selection as `workflows-export-<time>.zip`. Folders export their workflows and
 * subfolders, and a workflow inside a selected folder is exported once.
 */
export function useExportWorkflows(workspaceId: string | undefined) {
  const [isExporting, setIsExporting] = useState(false)
  const exporting = useRef(false)
  const posthog = usePostHog()

  const exportWorkflows = async (workflowIds: readonly string[], folderIds: readonly string[]) => {
    if (!workspaceId || exporting.current) return
    if (workflowIds.length === 0 && folderIds.length === 0) return
    exporting.current = true
    setIsExporting(true)
    try {
      const folderMap = getFolderMap(workspaceId)
      const rootFolder =
        workflowIds.length === 0 && folderIds.length === 1 ? folderMap[folderIds[0]] : undefined
      const selectedFolders = collectSelectedFolders([...folderIds], folderMap)
      const exportedFolderIds = new Set(selectedFolders.map((folder) => folder.id))
      const relativeTo = (folderId: string | null | undefined) =>
        folderId && folderId !== rootFolder?.id && exportedFolderIds.has(folderId) ? folderId : null
      const folders = selectedFolders
        .filter((folder) => folder.id !== rootFolder?.id)
        .map((folder) => ({ ...folder, parentId: relativeTo(folder.parentId) }))
      const selectedWorkflowIds = new Set(workflowIds)
      const workflowsToExport = getWorkflows(workspaceId)
        .filter(
          ({ id, folderId }) =>
            selectedWorkflowIds.has(id) || (folderId && exportedFolderIds.has(folderId))
        )
        .map(({ id, name, description, folderId }) => ({
          id,
          name,
          description,
          folderId: relativeTo(folderId),
        }))
      if (workflowsToExport.length === 0) {
        logger.warn('No workflows found to export', { workspaceId })
        return
      }

      const {
        downloadFile,
        exportFolderToZip,
        exportWorkflowToJson,
        fetchWorkflowsForExport,
        sanitizePathSegment,
      } = await loadImportExport()
      const { exported, failed } = await fetchWorkflowsForExport(workflowsToExport)
      const asJson = folderIds.length === 0 && exported.length === 1
      if (asJson) {
        downloadFile(
          exportWorkflowToJson(exported[0]),
          `${sanitizePathSegment(exported[0].workflow.name)}.json`,
          'application/json'
        )
      } else if (exported.length > 0) {
        const name = rootFolder?.name ?? `workflows-export-${Date.now()}`
        const zip = await exportFolderToZip(name, exported, folders, (failure) =>
          failed.push(failure)
        )
        const filename = `${sanitizePathSegment(name)}${rootFolder ? '-export' : ''}.zip`
        if (failed.length < workflowsToExport.length) downloadFile(zip, filename, 'application/zip')
      }
      toastFailedItems('export', failed, workflowsToExport.length)
      const count = workflowsToExport.length - failed.length
      if (count === 0) return
      captureEvent(posthog, 'workflow_exported', {
        workspace_id: workspaceId,
        workflow_count: count,
        format: asJson ? 'json' : 'zip',
      })
      logger.info('Workflows exported', { workspaceId, count, folderCount: folders.length })
    } catch (error) {
      logger.error('Error exporting workflows', { error })
      toast.error('Failed to export', { description: getErrorMessage(error, 'Try again.') })
    } finally {
      exporting.current = false
      setIsExporting(false)
    }
  }

  return { isExporting, exportWorkflows }
}
