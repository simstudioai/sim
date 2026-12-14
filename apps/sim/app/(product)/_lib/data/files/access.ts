'use client'

import { useMemo } from 'react'
import { createCapabilityGate } from '@/lib/permission-groups/capabilities'
import { DEFAULT_PERMISSION_GROUP_CONFIG } from '@/lib/permission-groups/fields'
import { useUserPermissionConfig } from '@/ee/access-control/hooks/permission-groups'
import { useWorkspacePermissionsQuery } from '@/hooks/queries/workspace'
import { useUserPermissions } from '@/hooks/use-user-permissions'

/**
 * What the viewer may do with a workspace's files: write access from their workspace role, and the
 * admin policy that governs sharing. The API enforces both; these only decide what is offered.
 */
export function useFileAccess(workspaceId: string) {
  const permissions = useWorkspacePermissionsQuery(workspaceId)
  const viewer = useUserPermissions(
    permissions.data ?? null,
    permissions.isLoading,
    permissions.error?.message ?? null
  )
  const { data: policy } = useUserPermissionConfig(workspaceId)
  const config = policy?.config ?? DEFAULT_PERMISSION_GROUP_CONFIG
  const isCapabilityAllowed = useMemo(() => createCapabilityGate(config), [config])
  return {
    canEdit: viewer.canEdit,
    /** The admin policy's gate: sharing, its access methods, and archive downloads. */
    isCapabilityAllowed,
  }
}
