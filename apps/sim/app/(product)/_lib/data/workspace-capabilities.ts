'use client'

import { useMemo } from 'react'
import {
  createCapabilityGate,
  isModelProviderAllowedBy,
} from '@/lib/permission-groups/capabilities'
import { DEFAULT_PERMISSION_GROUP_CONFIG } from '@/lib/permission-groups/fields'
import { useUserPermissionConfig } from '@/ee/access-control/hooks/permission-groups'
import { useWorkspacesQuery } from '@/hooks/queries/workspace'
import { useWorkspaceHostContextQuery } from '@/hooks/queries/workspace-host'

/**
 * The viewer's permission group in one workspace, the one way the product pages read it: the
 * group's config, the capability and model provider gates built from it, and the read itself for
 * its pending state and a retry. The workspace comes from the caller, never the URL.
 *
 * The pending rule: until the group answers, every gate reads the defaults, which allow. A page
 * that must not show what the group may hide waits for `policy` itself (`AccessBoundary` does).
 * The API enforces every rule again; these only decide what is offered.
 */
export function useWorkspaceCapabilities(workspaceId: string | undefined) {
  const policy = useUserPermissionConfig(workspaceId)
  const config = policy.data?.config ?? DEFAULT_PERMISSION_GROUP_CONFIG
  const isCapabilityAllowed = useMemo(() => createCapabilityGate(config), [config])
  const isModelProviderAllowed = (providerId: string) =>
    isModelProviderAllowedBy(config, providerId)
  return { policy, config, isCapabilityAllowed, isModelProviderAllowed }
}

/**
 * The viewer's role in a workspace, the one way a page reads it: `canEdit` for writers and admins,
 * `canAdmin` for admins. It comes from the workspace's host context, which the server resolves
 * with organization owners and admins counted, so no page fetches the roster to find the viewer.
 * Until that read answers, the role the shell's workspace list already holds stands in (counted
 * the same way), so a table draws its selection column from the first frame instead of adding it
 * once the read settles. With neither, both read false while `isPending` or after a failed read,
 * so a write is never offered and then withdrawn. The API authorizes every write again.
 */
export function useWorkspaceRole(workspaceId: string | undefined) {
  const host = useWorkspaceHostContextQuery(workspaceId ?? '')
  // Read only from the cache: the shell seeds the list into the document, and this never fetches it.
  const { data: workspaces } = useWorkspacesQuery(false)
  const listed = host.isPending
    ? workspaces?.find((workspace) => workspace.id === workspaceId)?.permissions
    : undefined
  const permission = host.data?.viewer.permission ?? listed
  return {
    canEdit: permission === 'write' || permission === 'admin',
    canAdmin: permission === 'admin',
    isPending: host.isPending && !listed,
  }
}
