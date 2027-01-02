'use client'

import { type ResourceScope, resourceScopeFromOwner } from '@/lib/core/resource-scope'
import { useOptionalOrganizationContext } from '@/app/o/[organizationId]/providers/organization-provider'
import { useResourceOwner } from '@/app/workspace/[workspaceId]/components/resource/resource-navigation'
import { hasWorkspaceMaxConnectorAccess } from '@/app/workspace/[workspaceId]/knowledge/[id]/components/connector-entitlements'
import { useOptionalWorkspaceHostContext } from '@/app/workspace/[workspaceId]/providers/workspace-host-provider'
import { useUserPermissionsContext } from '@/app/workspace/[workspaceId]/providers/workspace-permissions-context'

/** Shared connector UI reads the permissions of its actual resource owner. */
export function useConnectorScope(explicitScope?: ResourceScope) {
  const owner = useResourceOwner()
  const scope = explicitScope ?? resourceScopeFromOwner(owner)
  const organization = useOptionalOrganizationContext()
  const workspace = useOptionalWorkspaceHostContext()
  const permissions = useUserPermissionsContext()

  if (scope.kind === 'organization') {
    const context = organization?.organization.id === scope.organizationId ? organization : null
    return {
      scope,
      canAdmin: context?.viewer.isAdmin === true,
      memberAccessAvailable: context?.searchAccess.memberScoped === true,
      mirroredAccessAvailable: context?.searchAccess.sourceMirrored === true,
      hasMaxAccess: false,
    }
  }

  const context = workspace?.workspace.id === scope.workspaceId ? workspace : null
  return {
    scope,
    canAdmin: context !== null && permissions.hasAdminRole,
    memberAccessAvailable: context?.features?.knowledgeMemberAccess === true,
    mirroredAccessAvailable: context?.features?.knowledgeSourceMirroredAccess === true,
    hasMaxAccess: context ? hasWorkspaceMaxConnectorAccess(context.ownerBilling) : false,
  }
}
