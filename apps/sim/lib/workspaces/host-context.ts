import { cache } from 'react'
import type { WorkspaceHostContext } from '@/lib/api/contracts/workspaces'
import { payerHasChatAccess } from '@/lib/billing/core/chat-access'
import { getWorkspaceOwnerSubscriptionAccess } from '@/lib/billing/core/workspace-access'
import { resolveServerDeploymentShape } from '@/lib/core/config/deployment-shape.server'
import { isScopedCredentialGroupsAvailable } from '@/lib/credential-groups/scoped-availability'
import {
  isKnowledgeMemberAccessAvailable,
  resolveKnowledgeAccessAvailability,
} from '@/lib/knowledge/access/availability'
import { getOrganizationSettingsAccess } from '@/lib/organizations/settings-access'
import { checkWorkspaceAccess } from '@/lib/workspaces/permissions/utils'

/**
 * Resolves all workspace-bound identity and entitlement context from the routed
 * workspace after verifying the viewer's effective workspace permission.
 *
 * Session active-organization state is intentionally absent: it describes the
 * viewer's account, not the workspace host.
 */
async function resolveWorkspaceHostContextForViewer(
  workspaceId: string,
  userId: string
): Promise<WorkspaceHostContext | null> {
  const access = await checkWorkspaceAccess(workspaceId, userId)
  if (!access.exists || !access.hasAccess || !access.workspace || !access.permission) {
    return null
  }

  /**
   * The host is the paying organization. A workspace in a personal organization is hosted by its
   * billed account, exactly as an organization-less workspace was, so every billing, upgrade and
   * organization-feature decision made from this context keeps treating it as personal. The payer
   * is the workspace's organization or none, so its access is read alongside and kept only for a
   * paying organization.
   */
  const workspaceOrganizationId = access.workspace.organizationId
  const [ownerBilling, workspaceOrganizationAccess] = await Promise.all([
    getWorkspaceOwnerSubscriptionAccess(workspaceId),
    workspaceOrganizationId ? getOrganizationSettingsAccess(workspaceOrganizationId, userId) : null,
  ])
  const hostOrganizationId = ownerBilling.organizationId
  const hostOrganizationAccess = !hostOrganizationId
    ? { role: null, isMember: false, isAdmin: false }
    : hostOrganizationId === workspaceOrganizationId && workspaceOrganizationAccess
      ? workspaceOrganizationAccess
      : await getOrganizationSettingsAccess(hostOrganizationId, userId)
  const [credentialGroupsAvailable, knowledgeAccess, organizationSearch, chat] = await Promise.all([
    hostOrganizationId
      ? isScopedCredentialGroupsAvailable({
          kind: 'organization',
          organizationId: hostOrganizationId,
        })
      : Promise.resolve(false),
    resolveKnowledgeAccessAvailability({ workspaceId, ownerBilling }),
    hostOrganizationId && hostOrganizationAccess.isMember
      ? isKnowledgeMemberAccessAvailable({ organizationId: hostOrganizationId })
      : Promise.resolve(false),
    payerHasChatAccess({
      billingEntity: ownerBilling.organizationId
        ? { type: 'organization', id: ownerBilling.organizationId }
        : { type: 'user', id: access.workspace.billedAccountUserId },
      payerSubscription: { plan: ownerBilling.plan, status: ownerBilling.status },
    }),
  ])

  return {
    workspace: {
      id: access.workspace.id,
      name: access.workspace.name,
      workspaceMode: access.workspace.workspaceMode,
      billedAccountUserId: access.workspace.billedAccountUserId,
      allowPersonalApiKeys: access.workspace.allowPersonalApiKeys,
    },
    hostOrganizationId,
    ownerBilling,
    viewer: {
      permission: access.permission,
      isHostOrganizationMember: hostOrganizationAccess.isMember,
      isHostOrganizationAdmin: hostOrganizationAccess.isAdmin,
      organizationRole: hostOrganizationAccess.role,
    },
    features: {
      credentialGroups: credentialGroupsAvailable,
      organizationSearch,
      knowledgeMemberAccess: knowledgeAccess.memberScoped,
      knowledgeSourceMirroredAccess: knowledgeAccess.sourceMirrored,
      chat,
    },
    deployment: resolveServerDeploymentShape(),
  }
}

/**
 * Request-memoized workspace host resolution shared by nested Server
 * Components. Outside a Server Component render, React evaluates the resolver
 * normally without retaining a cross-request cache.
 */
export const getWorkspaceHostContextForViewer = cache(resolveWorkspaceHostContextForViewer)
