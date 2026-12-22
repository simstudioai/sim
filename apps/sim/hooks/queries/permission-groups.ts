'use client'

import { useQuery } from '@tanstack/react-query'
import { isApiClientError } from '@/lib/api/client/errors'
import { requestJson } from '@/lib/api/client/request'
import {
  getUserPermissionConfigContract,
  listOrganizationWorkspacesContract,
  type PermissionGroupWorkspaceRef,
  type UserPermissionConfig,
} from '@/lib/api/contracts/permission-groups'
import {
  PERMISSION_GROUPS_STALE_TIME,
  permissionGroupKeys,
} from '@/hooks/queries/utils/permission-group-keys'

/**
 * How many times a failed policy read is retried before the UI is left with no
 * answer, and the app default this raises it from.
 *
 * Consumers of this query fail CLOSED — the API-keys page withholds the create
 * button until the read succeeds, because offering a key type the server would
 * refuse is the only failure worth avoiding. That makes an unanswered question
 * a withheld capability, and the client's default query options give it no way
 * back: `retry: 1` on the web, `retryOnMount: false`, and `refetchOnWindowFocus`
 * off outside the desktop app. One transient failure would otherwise disable
 * the button for the rest of the session with nothing to say why.
 *
 * The read is a small, idempotent, cacheable GET, so retrying it is close to
 * free — cheap enough to justify self-healing rather than a page reload.
 */
const USER_PERMISSION_CONFIG_RETRIES = 3

/**
 * A refusal will not heal by asking again: the caller's session or membership
 * is what the server disagrees with, and three more requests spend latency to
 * arrive at the same 4xx. Only a transport failure or a 5xx is worth a retry.
 *
 * Stated as "a 5xx and nothing else" rather than "not a 4xx". `requestJson`
 * raises an `ApiClientError` carrying the response status for a body that fails
 * contract validation too, and that status is a `200` — deterministic, and
 * outside the 4xx band the narrower test would have let through.
 */
function retryUserPermissionConfig(failureCount: number, error: Error): boolean {
  if (isApiClientError(error) && (error.status < 500 || error.status >= 600)) return false
  return failureCount < USER_PERMISSION_CONFIG_RETRIES
}

export function useUserPermissionConfig(
  workspaceId?: string,
  options?: { refetchInterval?: number | false; refetchOnWindowFocus?: boolean }
) {
  return useQuery<UserPermissionConfig>({
    ...options,
    queryKey: permissionGroupKeys.userConfig(workspaceId),
    queryFn: async ({ signal }) => {
      const data = await requestJson(getUserPermissionConfigContract, {
        query: { workspaceId: workspaceId ?? '' },
        signal,
      })
      return data
    },
    enabled: Boolean(workspaceId),
    staleTime: PERMISSION_GROUPS_STALE_TIME,
    retry: retryUserPermissionConfig,
    /**
     * The self-heal. Without it a query left in error stays there for the life
     * of the browser session, because nothing else remounts it back to life:
     * `refetchOnWindowFocus` is off on the web, and the settings modal
     * unmounting and reopening is exactly the moment a user retries by hand.
     */
    retryOnMount: true,
  })
}

/**
 * The organization's workspaces with these ids, archived ones included, in the order given; an id
 * the organization no longer holds is left out. At most 100 ids, as a grant or place names.
 */
export function useOrganizationWorkspacesByIds(
  organizationId: string,
  workspaceIds: readonly string[]
) {
  return useQuery<PermissionGroupWorkspaceRef[]>({
    queryKey: permissionGroupKeys.orgWorkspacesByIds(organizationId, workspaceIds),
    queryFn: async ({ signal }) => {
      const data = await requestJson(listOrganizationWorkspacesContract, {
        params: { id: organizationId },
        query: { ids: [...workspaceIds] },
        signal,
      })
      const byId = new Map(data.workspaces.map((workspace) => [workspace.id, workspace]))
      return workspaceIds.flatMap((id) => byId.get(id) ?? [])
    },
    enabled: Boolean(organizationId) && workspaceIds.length > 0,
    staleTime: PERMISSION_GROUPS_STALE_TIME,
  })
}
