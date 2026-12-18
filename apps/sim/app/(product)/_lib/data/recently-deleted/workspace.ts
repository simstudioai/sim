'use client'

import { useQueryStates } from 'nuqs'
import {
  recentlyDeletedParsers,
  recentlyDeletedUrlKeys,
} from '@/app/(product)/_lib/data/recently-deleted/search-params'
import { useWorkspaceRole } from '@/app/(product)/_lib/data/workspace-capabilities'
import { useWorkspacesQuery } from '@/hooks/queries/workspace'

/**
 * The workspace whose deleted resources the workspace tabs list, picked in the URL from the
 * workspaces the viewer can open. With none picked, or one they can no longer open, it is the one
 * they opened last: the list arrives in visit order. Restoring needs write access there, as the
 * workspace's own Settings required; the API checks it again.
 */
export function useDeletedItemsWorkspace() {
  const [{ workspace: picked }, setView] = useQueryStates(
    recentlyDeletedParsers,
    recentlyDeletedUrlKeys
  )
  const list = useWorkspacesQuery()
  const workspaces = (list.data ?? []).map(({ id, name }) => ({ id, name }))
  const workspace = workspaces.find(({ id }) => id === picked) ?? workspaces[0]
  const { canEdit } = useWorkspaceRole(workspace?.id)
  return {
    /** A failed refetch keeps the workspaces already listed. */
    status: list.isRefetchError ? 'success' : list.status,
    error: list.error,
    retrying: list.isFetching,
    retry: () => void list.refetch(),
    workspaces,
    workspace,
    canRestore: canEdit,
    select: (workspaceId: string) => void setView({ workspace: workspaceId }),
  }
}
