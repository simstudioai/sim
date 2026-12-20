import type { WorkspacesResponse } from '@/lib/api/contracts'

export const WORKSPACE_LIST_STALE_TIME = 30 * 1000

/**
 * Normalizes the schema-parsed /api/workspaces payload into the cached shape.
 * Shared by the client workspace-list fetch and the workspace layout's
 * server-side sidebar prefetch so the two can never cache different shapes
 * under `workspaceKeys.list`.
 */
export function normalizeWorkspacesResponse(data: WorkspacesResponse): WorkspacesResponse {
  return {
    ...data,
    /** Defaults the invite flags, which an older server may leave out. */
    workspaces: data.workspaces.map((workspace) => ({
      ...workspace,
      inviteMembersEnabled: workspace.inviteMembersEnabled ?? false,
      inviteDisabledReason: workspace.inviteDisabledReason ?? null,
      inviteUpgradeRequired: workspace.inviteUpgradeRequired ?? false,
    })),
  }
}
