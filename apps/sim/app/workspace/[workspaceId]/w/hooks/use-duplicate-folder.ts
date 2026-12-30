import { useCallback, useState } from 'react'
import { createLogger } from '@sim/logger'
import { generateId } from '@sim/utils/id'
import { getUserFacingErrorMessage } from '@/lib/api/client/errors'
import { getChildFolders, getFolderById } from '@/lib/folders/tree'
import type { FailedItem } from '@/lib/workflows/operations/import-export'
import { toastFailedItems } from '@/app/workspace/[workspaceId]/w/hooks/toast-failed-items'
import { useDuplicateFolderMutation } from '@/hooks/queries/folders'
import { getFolderMap } from '@/hooks/queries/utils/folder-cache'
import { useFolderStore } from '@/stores/folders/store'

const logger = createLogger('useDuplicateFolder')

interface UseDuplicateFolderProps {
  workspaceId: string
  /**
   * The folder ID(s) to duplicate
   */
  folderIds: string | string[]
  onSuccess?: () => void
}

/**
 * Hook for managing folder duplication.
 *
 * @param props - Hook configuration
 * @returns Duplicate folder handlers and state
 */
export function useDuplicateFolder({ workspaceId, folderIds, onSuccess }: UseDuplicateFolderProps) {
  const duplicateFolderMutation = useDuplicateFolderMutation()
  const [isDuplicating, setIsDuplicating] = useState(false)

  const generateDuplicateName = useCallback((baseName: string, siblingNames: Set<string>) => {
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
   * Duplicate the folder(s)
   */
  const handleDuplicateFolder = useCallback(async () => {
    if (isDuplicating) {
      return
    }

    if (!folderIds) {
      return
    }

    setIsDuplicating(true)
    try {
      const folderIdsToDuplicate = Array.isArray(folderIds) ? folderIds : [folderIds]

      const duplicatedIds: string[] = []
      const failed: FailedItem[] = []
      const folderMap = getFolderMap(workspaceId)

      for (const folderId of folderIdsToDuplicate) {
        const folder = getFolderById(folderMap, folderId)

        if (!folder) {
          logger.warn('Attempted to duplicate folder that no longer exists', { folderId })
          continue
        }

        const siblingNames = new Set(
          getChildFolders(folderMap, folder.parentId).map((sibling) => sibling.name)
        )
        siblingNames.add(folder.name)

        const duplicateName = generateDuplicateName(folder.name, siblingNames)

        try {
          const result = await duplicateFolderMutation.mutateAsync({
            id: folderId,
            workspaceId,
            name: duplicateName,
            parentId: folder.parentId,
            newId: generateId(),
          })
          duplicatedIds.push(result.id)
        } catch (error) {
          logger.error('Failed to duplicate folder', { folderId, error })
          failed.push({ name: folder.name, reason: getUserFacingErrorMessage(error, 'Try again') })
        }
      }

      toastFailedItems('duplicate', failed, folderIdsToDuplicate.length)
      if (duplicatedIds.length === 0) return

      const { clearSelection } = useFolderStore.getState()
      clearSelection()

      logger.info('Folder(s) duplicated', {
        folderIds: folderIdsToDuplicate,
        duplicatedIds,
      })

      onSuccess?.()
    } finally {
      setIsDuplicating(false)
    }
  }, [
    folderIds,
    generateDuplicateName,
    isDuplicating,
    duplicateFolderMutation,
    workspaceId,
    onSuccess,
  ])

  return {
    isDuplicating,
    handleDuplicateFolder,
  }
}
