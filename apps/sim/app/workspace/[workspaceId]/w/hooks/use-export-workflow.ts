import { useCallback, useRef, useState } from 'react'
import { toast } from '@sim/emcn'
import { createLogger } from '@sim/logger'
import { getUserFacingErrorMessage } from '@/lib/api/client/errors'
import { captureEvent } from '@/lib/posthog/client'
import { loadImportExport } from '@/lib/workflows/operations/load-import-export'
import { toastFailedItems } from '@/app/workspace/[workspaceId]/w/hooks/toast-failed-items'
import { getWorkflows } from '@/hooks/queries/utils/workflow-cache'
import { usePostHog } from '@/hooks/use-posthog'
import { useFolderStore } from '@/stores/folders/store'

const logger = createLogger('useExportWorkflow')

interface UseExportWorkflowProps {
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
 * Hook for managing workflow export to JSON or ZIP.
 */
export function useExportWorkflow({ workspaceId, onSuccess }: UseExportWorkflowProps) {
  const [isExporting, setIsExporting] = useState(false)
  const posthog = usePostHog()

  const onSuccessRef = useRef(onSuccess)
  onSuccessRef.current = onSuccess

  const workspaceIdRef = useRef(workspaceId)
  workspaceIdRef.current = workspaceId

  const posthogRef = useRef(posthog)
  posthogRef.current = posthog

  /**
   * Export the workflow(s) to JSON or ZIP
   * - Single workflow: exports as JSON file
   * - Multiple workflows: exports as ZIP file containing all JSON files
   */
  const handleExportWorkflow = useCallback(
    async (workflowIds: string | string[]) => {
      if (isExporting) {
        return
      }

      if (!workflowIds || (Array.isArray(workflowIds) && workflowIds.length === 0)) {
        return
      }

      setIsExporting(true)
      try {
        const workflowIdsToExport = Array.isArray(workflowIds) ? workflowIds : [workflowIds]

        logger.info('Starting workflow export', {
          workflowIdsToExport,
          count: workflowIdsToExport.length,
        })

        if (!workspaceIdRef.current) return
        const {
          downloadFile,
          exportWorkflowsToZip,
          exportWorkflowToJson,
          fetchWorkflowsForExport,
          sanitizePathSegment,
        } = await loadImportExport()
        const workflowMap = new Map(getWorkflows(workspaceIdRef.current).map((w) => [w.id, w]))
        const workflowsToExport = workflowIdsToExport.flatMap((workflowId) => {
          const workflow = workflowMap.get(workflowId)
          if (!workflow) {
            logger.warn(`Workflow ${workflowId} not found in registry`)
            return []
          }
          const { id, name, description, folderId } = workflow
          return [{ id, name, description, folderId }]
        })

        const { exported: exportedWorkflows, failed } =
          await fetchWorkflowsForExport(workflowsToExport)

        if (exportedWorkflows.length === 0) {
          toastFailedItems('export', failed, workflowsToExport.length)
          return
        }

        if (exportedWorkflows.length === 1) {
          const jsonContent = exportWorkflowToJson(exportedWorkflows[0])
          const filename = `${sanitizePathSegment(exportedWorkflows[0].workflow.name)}.json`
          downloadFile(jsonContent, filename, 'application/json')
        } else {
          const zipBlob = await exportWorkflowsToZip(exportedWorkflows)
          const zipFilename = `workflows-export-${Date.now()}.zip`
          downloadFile(zipBlob, zipFilename, 'application/zip')
        }
        toastFailedItems('export', failed, workflowsToExport.length)

        const { clearSelection } = useFolderStore.getState()
        clearSelection()

        captureEvent(posthogRef.current, 'workflow_exported', {
          workspace_id: workspaceIdRef.current ?? '',
          workflow_count: exportedWorkflows.length,
          format: exportedWorkflows.length === 1 ? 'json' : 'zip',
        })

        logger.info('Workflow(s) exported successfully', {
          workflowIds: workflowIdsToExport,
          count: exportedWorkflows.length,
          format: exportedWorkflows.length === 1 ? 'JSON' : 'ZIP',
        })

        onSuccessRef.current?.()
      } catch (error) {
        logger.error('Error exporting workflow(s):', { error })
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
    handleExportWorkflow,
  }
}
