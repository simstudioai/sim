import { useCallback, useRef, useState } from 'react'
import { createLogger } from '@sim/logger'
import { useQueryClient } from '@tanstack/react-query'
import { useRouter } from 'next/navigation'
import { toastError } from '@/lib/api/client/error-toast'
import { getUserFacingErrorMessage } from '@/lib/api/client/errors'
import { captureEvent } from '@/lib/posthog/client'
import type { FailedItem } from '@/lib/workflows/operations/import-export'
import { loadImportExport } from '@/lib/workflows/operations/load-import-export'
import { toastFailedItems } from '@/app/workspace/[workspaceId]/w/hooks/toast-failed-items'
import { useCreateFolder } from '@/hooks/queries/folders'
import { folderKeys } from '@/hooks/queries/utils/folder-keys'
import { invalidateWorkflowLists } from '@/hooks/queries/utils/invalidate-workflow-lists'
import { useCreateWorkflow } from '@/hooks/queries/workflows'
import { usePostHog } from '@/hooks/use-posthog'
import { clearPendingWorkflowDiff } from '@/stores/workflow-diff/clear-pending'

const logger = createLogger('useImportWorkflow')

interface UseImportWorkflowProps {
  workspaceId: string
}

/**
 * Custom hook to handle workflow import functionality.
 * Supports importing from:
 * - Single JSON file
 * - Multiple JSON files
 * - ZIP file containing multiple workflows with folder structure
 *
 * @param props - Configuration object containing workspaceId
 * @returns Import state and handlers
 */
export function useImportWorkflow({ workspaceId }: UseImportWorkflowProps) {
  const router = useRouter()
  const { mutateAsync: createWorkflow } = useCreateWorkflow()
  const queryClient = useQueryClient()
  const { mutateAsync: createFolder } = useCreateFolder()
  const posthog = usePostHog()
  const posthogRef = useRef(posthog)
  posthogRef.current = posthog
  const [isImporting, setIsImporting] = useState(false)

  /**
   * Import a single workflow
   */
  const importSingleWorkflow = useCallback(
    async (content: string, filename: string, folderId?: string, sortOrder?: number) => {
      const [{ persistImportedWorkflow }] = await Promise.all([
        loadImportExport(),
        clearPendingWorkflowDiff(),
      ])
      const result = await persistImportedWorkflow({
        content,
        filename,
        workspaceId,
        folderId,
        sortOrder,
        createWorkflow: async ({ name, description, workspaceId, folderId, sortOrder }) =>
          createWorkflow({
            name,
            description,
            workspaceId,
            folderId,
            sortOrder,
            deduplicate: true,
          }),
      })

      if (!result) {
        throw new Error('The file does not contain valid workflow JSON.')
      }

      return result.workflowId
    },
    [createWorkflow, workspaceId]
  )

  /**
   * Handle file selection and read
   */
  const handleFileChange = useCallback(
    async (event: React.ChangeEvent<HTMLInputElement>) => {
      const files = event.target.files
      if (!files || files.length === 0) return

      setIsImporting(true)
      try {
        const { extractWorkflowsFromFiles, extractWorkflowsFromZip, sanitizePathSegment } =
          await loadImportExport()
        const fileArray = Array.from(files)
        const hasZip = fileArray.some((f) => f.name.toLowerCase().endsWith('.zip'))
        const jsonFiles = fileArray.filter((f) => f.name.toLowerCase().endsWith('.json'))

        const importedWorkflowIds: string[] = []
        const failed: FailedItem[] = []
        let attempted = 0

        if (hasZip && fileArray.length === 1) {
          const zipFile = fileArray[0]
          const { workflows: extractedWorkflows, metadata } = await extractWorkflowsFromZip(
            zipFile
          ).catch((error: unknown) => {
            throw new Error('Failed to import ZIP file. Check that it is a valid ZIP archive.', {
              cause: error,
            })
          })

          const folderName = metadata?.workspaceName || zipFile.name.replace(/\.zip$/i, '')
          const importFolder = await createFolder({
            name: folderName,
            workspaceId,
          })
          const folderMap = new Map<string, string>()

          if (metadata?.folders && metadata.folders.length > 0) {
            type ExportedFolder = {
              id: string
              name: string
              parentId: string | null
              sortOrder?: number
            }
            const foldersById = new Map<string, ExportedFolder>(
              metadata.folders.map((f) => [f.id, f])
            )
            const oldIdToNewId = new Map<string, string>()

            const buildPath = (folderId: string): string => {
              const pathParts: string[] = []
              let currentId: string | null = folderId
              while (currentId && foldersById.has(currentId)) {
                const folder: ExportedFolder = foldersById.get(currentId)!
                pathParts.unshift(sanitizePathSegment(folder.name))
                currentId = folder.parentId
              }
              return pathParts.join('/')
            }

            const createFolderRecursive = async (folder: ExportedFolder): Promise<string> => {
              if (oldIdToNewId.has(folder.id)) {
                return oldIdToNewId.get(folder.id)!
              }

              let parentId = importFolder.id
              if (folder.parentId && foldersById.has(folder.parentId)) {
                parentId = await createFolderRecursive(foldersById.get(folder.parentId)!)
              }

              const newFolder = await createFolder({
                name: folder.name,
                workspaceId,
                parentId,
                sortOrder: folder.sortOrder,
              })
              oldIdToNewId.set(folder.id, newFolder.id)
              folderMap.set(buildPath(folder.id), newFolder.id)
              return newFolder.id
            }

            for (const folder of metadata.folders) {
              await createFolderRecursive(folder)
            }
          }

          attempted = extractedWorkflows.length
          for (const workflow of extractedWorkflows) {
            try {
              let targetFolderId = importFolder.id

              if (workflow.folderPath.length > 0) {
                const folderPathKey = workflow.folderPath.join('/')

                if (folderMap.has(folderPathKey)) {
                  targetFolderId = folderMap.get(folderPathKey)!
                } else {
                  let parentId = importFolder.id
                  for (let i = 0; i < workflow.folderPath.length; i++) {
                    const pathSegment = workflow.folderPath.slice(0, i + 1).join('/')
                    const folderNameForSegment = workflow.folderPath[i]

                    if (!folderMap.has(pathSegment)) {
                      const subFolder = await createFolder({
                        name: folderNameForSegment,
                        workspaceId,
                        parentId,
                      })
                      folderMap.set(pathSegment, subFolder.id)
                      parentId = subFolder.id
                    } else {
                      parentId = folderMap.get(pathSegment)!
                    }
                  }
                  targetFolderId = folderMap.get(folderPathKey)!
                }
              }

              const workflowId = await importSingleWorkflow(
                workflow.content,
                workflow.name,
                targetFolderId,
                workflow.sortOrder
              )
              if (workflowId) importedWorkflowIds.push(workflowId)
            } catch (error) {
              logger.error('Failed to import workflow', { name: workflow.name, error })
              failed.push({
                name: workflow.name,
                reason: getUserFacingErrorMessage(error, 'Try again.'),
              })
            }
          }
        } else if (jsonFiles.length > 0) {
          const extractedWorkflows = await extractWorkflowsFromFiles(jsonFiles)
          attempted = extractedWorkflows.length

          for (const workflow of extractedWorkflows) {
            try {
              const workflowId = await importSingleWorkflow(workflow.content, workflow.name)
              if (workflowId) importedWorkflowIds.push(workflowId)
            } catch (error) {
              logger.error('Failed to import workflow', { name: workflow.name, error })
              failed.push({
                name: workflow.name,
                reason: getUserFacingErrorMessage(error, 'Try again.'),
              })
            }
          }
        }

        await invalidateWorkflowLists(queryClient, workspaceId)
        await queryClient.invalidateQueries({ queryKey: folderKeys.list(workspaceId) })

        toastFailedItems('import', failed, attempted)
        logger.info('Import complete', { importedCount: importedWorkflowIds.length })

        if (importedWorkflowIds.length > 0) {
          captureEvent(posthogRef.current, 'workflow_imported', {
            workspace_id: workspaceId,
            workflow_count: importedWorkflowIds.length,
            format: hasZip && fileArray.length === 1 ? 'zip' : 'json',
          })
          router.push(
            `/workspace/${workspaceId}/w/${importedWorkflowIds[importedWorkflowIds.length - 1]}`
          )
        }
      } catch (error) {
        logger.error('Failed to import workflows:', error)
        toastError("Couldn't import workflows", error)
      } finally {
        setIsImporting(false)

        if (event.target) {
          event.target.value = ''
        }
      }
    },
    [importSingleWorkflow, workspaceId, router, createFolder, queryClient]
  )

  return {
    isImporting,
    handleFileChange,
  }
}
