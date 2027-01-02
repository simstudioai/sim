import { useCallback, useRef, useState } from 'react'
import { createLogger } from '@sim/logger'
import { generateId } from '@sim/utils/id'
import { useRouter } from 'next/navigation'
import { getUserFacingErrorMessage } from '@/lib/api/client/errors'
import { getChildFolders, getFolderById } from '@/lib/folders/tree'
import type { FailedItem } from '@/lib/workflows/operations/import-export'
import { toastFailedItems } from '@/app/workspace/[workspaceId]/w/hooks/toast-failed-items'
import { useDuplicateFolderMutation } from '@/hooks/queries/folders'
import { getFolderMap } from '@/hooks/queries/utils/folder-cache'
import { getWorkflows } from '@/hooks/queries/utils/workflow-cache'
import { useDuplicateWorkflowMutation } from '@/hooks/queries/workflows'
import { useFolderStore } from '@/stores/folders/store'

const logger = createLogger('useDuplicateSelection')

interface UseDuplicateSelectionProps {
  /**
   * Current workspace ID
   */
  workspaceId: string
  /**
   * Optional callback after successful duplication
   */
  onSuccess?: () => void
}

/**
 * Hook for managing unified duplication of workflows and folders.
 * Handles mixed selection by duplicating all selected items.
 *
 * @param props - Hook configuration
 * @returns Duplicate selection handlers and state
 */
export function useDuplicateSelection({ workspaceId, onSuccess }: UseDuplicateSelectionProps) {
  const router = useRouter()
  const duplicateWorkflowMutation = useDuplicateWorkflowMutation()
  const duplicateFolderMutation = useDuplicateFolderMutation()
  const [isDuplicating, setIsDuplicating] = useState(false)

  const workspaceIdRef = useRef(workspaceId)
  workspaceIdRef.current = workspaceId

  const onSuccessRef = useRef(onSuccess)
  onSuccessRef.current = onSuccess

  const generateDuplicateFolderName = useCallback((baseName: string, siblingNames: Set<string>) => {
    const trimmedName = (baseName || 'Untitled Folder').trim()
    let candidate = `${trimmedName} Copy`
    let counter = 2

    while (siblingNames.has(candidate)) {
      candidate = `${trimmedName} Copy ${counter}`
      counter += 1
    }

    return candidate
  }, [])

  /**
   * Duplicate all selected workflows and folders
   */
  const handleDuplicateSelection = useCallback(
    async (workflowIds: string[], folderIds: string[]) => {
      if (isDuplicating) return
      if (workflowIds.length === 0 && folderIds.length === 0) return

      setIsDuplicating(true)
      try {
        const workflowMap = new Map(getWorkflows(workspaceIdRef.current).map((w) => [w.id, w]))
        const folderMap = getFolderMap(workspaceIdRef.current)

        const duplicatedWorkflowIds: string[] = []
        const duplicatedFolderIds: string[] = []
        const failed: FailedItem[] = []

        for (const folderId of folderIds) {
          const folder = getFolderById(folderMap, folderId)
          if (!folder) {
            logger.warn(`Folder ${folderId} not found, skipping`)
            continue
          }

          const siblingNames = new Set(
            getChildFolders(folderMap, folder.parentId).map((sibling) => sibling.name)
          )
          siblingNames.add(folder.name)

          const duplicateName = generateDuplicateFolderName(folder.name, siblingNames)

          try {
            const result = await duplicateFolderMutation.mutateAsync({
              id: folderId,
              workspaceId: workspaceIdRef.current,
              name: duplicateName,
              parentId: folder.parentId,
              newId: generateId(),
            })
            duplicatedFolderIds.push(result.id)
          } catch (error) {
            logger.error('Failed to duplicate folder', { folderId, error })
            failed.push({
              name: folder.name,
              reason: getUserFacingErrorMessage(error, 'Try again'),
            })
          }
        }

        for (const workflowId of workflowIds) {
          const workflow = workflowMap.get(workflowId)
          if (!workflow) {
            logger.warn(`Workflow ${workflowId} not found, skipping`)
            continue
          }

          try {
            const result = await duplicateWorkflowMutation.mutateAsync({
              workspaceId: workspaceIdRef.current,
              sourceId: workflowId,
              name: `${workflow.name} (Copy)`,
              description: workflow.description,
              folderId: workflow.folderId,
              newId: generateId(),
            })
            duplicatedWorkflowIds.push(result.id)
          } catch (error) {
            logger.error('Failed to duplicate workflow', { workflowId, error })
            failed.push({
              name: workflow.name,
              reason: getUserFacingErrorMessage(error, 'Try again'),
            })
          }
        }

        toastFailedItems('duplicate', failed, folderIds.length + workflowIds.length)
        if (duplicatedWorkflowIds.length === 0 && duplicatedFolderIds.length === 0) return

        const { clearSelection, clearFolderSelection } = useFolderStore.getState()
        clearSelection()
        clearFolderSelection()

        logger.info('Selection duplicated', {
          workflowIds,
          folderIds,
          duplicatedWorkflowIds,
          duplicatedFolderIds,
        })

        if (
          failed.length === 0 &&
          duplicatedWorkflowIds.length === 1 &&
          duplicatedFolderIds.length === 0
        ) {
          router.push(`/workspace/${workspaceIdRef.current}/w/${duplicatedWorkflowIds[0]}`)
        }

        onSuccessRef.current?.()
      } finally {
        setIsDuplicating(false)
      }
    },
    [
      isDuplicating,
      generateDuplicateFolderName,
      duplicateFolderMutation,
      duplicateWorkflowMutation,
      router,
    ]
  )

  return {
    isDuplicating,
    handleDuplicateSelection,
  }
}
