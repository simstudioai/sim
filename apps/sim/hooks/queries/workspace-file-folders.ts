import { toast } from '@sim/emcn'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { getUserFacingErrorMessage } from '@/lib/api/client/errors'
import { requestJson } from '@/lib/api/client/request'
import {
  bulkArchiveWorkspaceFileItemsContract,
  createWorkspaceFileFolderContract,
  listWorkspaceFileFoldersContract,
  moveWorkspaceFileItemsContract,
  restoreWorkspaceFileFolderContract,
  updateWorkspaceFileFolderContract,
  type WorkspaceFileFolderApi,
} from '@/lib/api/contracts/workspace-file-folders'
import { extractWorkspaceFileContract } from '@/lib/api/contracts/workspace-files'
import {
  buildWorkspaceFileFolderDisplayPath,
  parseWorkspaceFileFolderDisplayPath,
} from '@/lib/workspace-files/folder-display-path'
import { recentlyDeletedKeys } from '@/hooks/queries/utils/recently-deleted-keys'
import { invalidateWorkspaceFileReads } from '@/hooks/queries/utils/workspace-file-cache'
import { workspaceFilesKeys } from '@/hooks/queries/utils/workspace-file-keys'

type WorkspaceFileFolderScope = 'active' | 'archived' | 'all'
export type { WorkspaceFileFolderApi }

export const WORKSPACE_FILE_FOLDERS_STALE_TIME = 30 * 1000
export const WORKSPACE_FILE_BROWSER_INVALIDATION_KEY = 'workspace-file-browsers'

export const workspaceFileFolderKeys = {
  all: ['workspaceFileFolders'] as const,
  lists: () => [...workspaceFileFolderKeys.all, 'list'] as const,
  workspaceLists: (workspaceId: string) =>
    [...workspaceFileFolderKeys.lists(), workspaceId] as const,
  list: (workspaceId: string, scope: WorkspaceFileFolderScope = 'active') =>
    [...workspaceFileFolderKeys.workspaceLists(workspaceId), scope] as const,
}

async function fetchWorkspaceFileFolders(
  workspaceId: string,
  scope: WorkspaceFileFolderScope,
  signal?: AbortSignal
): Promise<WorkspaceFileFolderApi[]> {
  const data = await requestJson(listWorkspaceFileFoldersContract, {
    params: { id: workspaceId },
    query: { scope },
    signal,
  })
  return data.folders
}

/**
 * Invalidates everything a file browser shows for the workspace — its folder tree and every file
 * read (list walks, searches, folder rollups, lookups, records) — and storage usage. Settles once
 * the mounted ones have refetched.
 */
export function invalidateWorkspaceFileBrowsers(
  queryClient: ReturnType<typeof useQueryClient>,
  workspaceId: string
) {
  return Promise.all([
    queryClient.invalidateQueries({
      queryKey: workspaceFileFolderKeys.workspaceLists(workspaceId),
    }),
    invalidateWorkspaceFileReads(queryClient, workspaceId),
    queryClient.invalidateQueries({ queryKey: workspaceFilesKeys.storageInfo() }),
  ])
}

export function useWorkspaceFileFolders(
  workspaceId: string,
  scope: WorkspaceFileFolderScope = 'active',
  options?: { enabled?: boolean }
) {
  return useQuery({
    queryKey: workspaceFileFolderKeys.list(workspaceId, scope),
    queryFn: ({ signal }) => fetchWorkspaceFileFolders(workspaceId, scope, signal),
    enabled: Boolean(workspaceId) && (options?.enabled ?? true),
    staleTime: WORKSPACE_FILE_FOLDERS_STALE_TIME,
    placeholderData: keepPreviousData,
  })
}

export function useCreateWorkspaceFileFolder() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (variables: {
      workspaceId: string
      name: string
      parentId?: string | null
    }) => {
      const data = await requestJson(createWorkspaceFileFolderContract, {
        params: { id: variables.workspaceId },
        body: { name: variables.name, parentId: variables.parentId },
      })
      return data.folder
    },
    onSettled: (_data, _error, variables) => {
      invalidateWorkspaceFileBrowsers(queryClient, variables.workspaceId)
    },
  })
}

export function useExtractWorkspaceFile() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (variables: { workspaceId: string; fileId: string; fileName: string }) =>
      requestJson(extractWorkspaceFileContract, {
        params: { id: variables.workspaceId, fileId: variables.fileId },
      }),
    onSuccess: (data, variables) => {
      toast.success(`Unzipped "${variables.fileName}" into "${data.folderName}"`)
    },
    onSettled: (_data, _error, variables) => {
      invalidateWorkspaceFileBrowsers(queryClient, variables.workspaceId)
    },
  })
}

export function useUpdateWorkspaceFileFolder() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (variables: {
      workspaceId: string
      folderId: string
      updates: { name?: string; parentId?: string | null; sortOrder?: number }
    }) => {
      const data = await requestJson(updateWorkspaceFileFolderContract, {
        params: { id: variables.workspaceId, folderId: variables.folderId },
        body: variables.updates,
      })
      return data.folder
    },
    onMutate: async ({ workspaceId, folderId, updates }) => {
      await queryClient.cancelQueries({
        queryKey: workspaceFileFolderKeys.workspaceLists(workspaceId),
      })
      const previous = queryClient.getQueryData<WorkspaceFileFolderApi[]>(
        workspaceFileFolderKeys.list(workspaceId, 'active')
      )
      if (previous) {
        const target = previous.find((f) => f.id === folderId)
        const oldPath = target?.path
        const newPath =
          updates.name !== undefined && oldPath !== undefined
            ? buildWorkspaceFileFolderDisplayPath([
                ...parseWorkspaceFileFolderDisplayPath(oldPath).slice(0, -1),
                updates.name,
              ])
            : oldPath

        queryClient.setQueryData<WorkspaceFileFolderApi[]>(
          workspaceFileFolderKeys.list(workspaceId, 'active'),
          previous.map((f) => {
            if (f.id === folderId) {
              return { ...f, ...updates, ...(newPath !== undefined ? { path: newPath } : {}) }
            }
            // Recompute descendant paths so breadcrumbs stay correct during the optimistic window
            if (
              updates.name !== undefined &&
              oldPath !== undefined &&
              newPath !== undefined &&
              f.path?.startsWith(`${oldPath}/`)
            ) {
              return { ...f, path: `${newPath}${f.path.slice(oldPath.length)}` }
            }
            return f
          })
        )
      }
      return { previous }
    },
    onError: (err, variables, context) => {
      if (context?.previous) {
        queryClient.setQueryData(
          workspaceFileFolderKeys.list(variables.workspaceId, 'active'),
          context.previous
        )
      }
      toast.error("Couldn't update folder", { description: getUserFacingErrorMessage(err, '') })
    },
    onSettled: (_data, _error, variables) => {
      invalidateWorkspaceFileBrowsers(queryClient, variables.workspaceId)
    },
  })
}

export function useMoveWorkspaceFileItems() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (variables: {
      workspaceId: string
      fileIds: string[]
      folderIds: string[]
      targetFolderId?: string | null
    }) => {
      return requestJson(moveWorkspaceFileItemsContract, {
        params: { id: variables.workspaceId },
        body: {
          fileIds: variables.fileIds,
          folderIds: variables.folderIds,
          targetFolderId: variables.targetFolderId,
        },
      })
    },
    onSuccess: (_data, variables) => {
      const total = variables.fileIds.length + variables.folderIds.length
      toast.success(
        `Moved ${total} item${total === 1 ? '' : 's'} ${variables.targetFolderId ? 'to folder' : 'to Files'}`
      )
    },
    onError: (error) => {
      toast.error("Couldn't move items", { description: getUserFacingErrorMessage(error, '') })
    },
    onSettled: (_data, _error, variables) => {
      invalidateWorkspaceFileBrowsers(queryClient, variables.workspaceId)
    },
  })
}

export function useBulkArchiveWorkspaceFileItems() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (variables: {
      workspaceId: string
      fileIds: string[]
      folderIds: string[]
    }) => {
      return requestJson(bulkArchiveWorkspaceFileItemsContract, {
        params: { id: variables.workspaceId },
        body: { fileIds: variables.fileIds, folderIds: variables.folderIds },
      })
    },
    onSuccess: (_data, variables) => {
      const total = variables.fileIds.length + variables.folderIds.length
      toast.success(`Moved ${total} item${total === 1 ? '' : 's'} to trash`)
    },
    onSettled: (_data, _error, variables) => {
      invalidateWorkspaceFileBrowsers(queryClient, variables.workspaceId)
    },
  })
}

export function useRestoreWorkspaceFileFolder() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (variables: { workspaceId: string; folderId: string }) =>
      requestJson(restoreWorkspaceFileFolderContract, {
        params: { id: variables.workspaceId, folderId: variables.folderId },
      }),
    onSuccess: () => {
      toast.success('Folder restored')
    },
    onError: (err) => {
      toast.error("Couldn't restore folder", { description: getUserFacingErrorMessage(err, '') })
    },
    onSettled: (_data, _error, variables) => {
      queryClient.invalidateQueries({ queryKey: recentlyDeletedKeys.lists() })
      invalidateWorkspaceFileBrowsers(queryClient, variables.workspaceId)
    },
  })
}
