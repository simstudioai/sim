import { requirePrincipalSubjectUserId } from '@sim/auth/principal'
import { catalogDelegationPolicy } from '@/lib/catalog/application/authorization'
import { loadCatalogWorkspaceContext, resolveCatalogGate } from '@/lib/catalog/application/context'
import { catalogOperations } from '@/lib/catalog/application/operations'
import { defineAuthorizedWorkspaceUseCase } from '@/lib/core/application'
import { getAllowedIntegrationsFromEnv } from '@/lib/core/config/env-flags'
import { isScopedCredentialGroupsAvailable } from '@/lib/credential-groups/scoped-availability'
import { createIntegrationAccessPolicy } from '@/lib/integrations/access'
import {
  getIntegrationAvailability,
  getOAuthServiceAvailability,
} from '@/lib/integrations/availability.server'
import { isKnowledgeMemberAccessAvailable } from '@/lib/knowledge/access/availability'
import { getAllOAuthServices } from '@/lib/oauth/utils'
import { findOrganizationMemberRecord } from '@/lib/organizations/queries'
import { capabilityDeniedBy } from '@/lib/permission-groups/capabilities'
import { resolvePermissionGroupConfig } from '@/lib/permission-groups/config-scope.server'

export interface ListWorkspaceAppsInput {
  workspaceId: string
}

/** Organization Search runs only in an organization that has Search, for one of its members. */
async function isOrganizationSearchEnabled(
  organizationId: string,
  userId: string
): Promise<boolean> {
  if (!(await findOrganizationMemberRecord(organizationId, userId))) return false
  return isKnowledgeMemberAccessAvailable({ organizationId })
}

/**
 * The integration access policy the viewer's apps in one workspace are judged by, the same one the
 * workflow editor's pickers apply: the workspace's permission group, the deployment's allowlist and
 * configuration, and the catalog gate's block visibility. `resolveIntegrationAccess` reads each
 * app's verdict from it. Also which OAuth providers this deployment can complete a sign-in for,
 * whether the permission group lets the viewer connect a personal account or token, and whether it
 * leaves the workspace's integrations open at all, which every credential use case refuses without.
 */
export const listWorkspaceApps = defineAuthorizedWorkspaceUseCase({
  operation: catalogOperations.listWorkspaceApps,
  resolveContext: ({ input }: { input: ListWorkspaceAppsInput }) =>
    loadCatalogWorkspaceContext(input.workspaceId),
  authorizationOptions: { delegation: catalogDelegationPolicy },
  async execute({ principal, context }) {
    const userId = requirePrincipalSubjectUserId(principal)
    const organizationId = context.workspaceOrganizationId
    const [gate, groupConfig, credentialGroupsEnabled, organizationSearchEnabled] =
      await Promise.all([
        resolveCatalogGate(principal, context),
        resolvePermissionGroupConfig(userId, context.workspaceId, undefined),
        organizationId
          ? isScopedCredentialGroupsAvailable({ kind: 'organization', organizationId })
          : false,
        organizationId ? isOrganizationSearchEnabled(organizationId, userId) : false,
      ])
    const policy = createIntegrationAccessPolicy({
      groupConfig,
      groupAllowlist: groupConfig?.allowedIntegrations ?? null,
      deploymentAllowlist: getAllowedIntegrationsFromEnv(),
      availability: getIntegrationAvailability(),
      visibility: gate.visibility,
      credentialGroupsEnabled,
      organizationSearchEnabled,
    })
    return {
      policy,
      oauthAvailability: getOAuthServiceAvailability(getAllOAuthServices()),
      personalCredentialsAllowed: !capabilityDeniedBy('credentials.personal', groupConfig),
      integrationsAllowed: !capabilityDeniedBy('integrations.manage', groupConfig),
    }
  },
})
