import {
  isUserCredentialPrincipal,
  type Principal,
  resolvePrincipalSubjectUserId,
} from '@sim/auth/principal'
import { getAllowedIntegrationsFromEnv } from '@/lib/core/config/env-flags'
import { resolvePermissionGroupConfig } from '@/lib/permission-groups/config-scope.server'
import { principalHoldsGrants } from '@/lib/permission-groups/governed-subject'
import { intersectAccessControlAllowlists } from '@/lib/permission-groups/integration-allowlist'
import { getUserPermissionConfigForOrganization } from '@/lib/permission-groups/resolve.server'

/**
 * The workspace integration gate, shared by every catalog that projects
 * caller-specific integration availability.
 *
 * It exists as one module because it has two independent consumers — the
 * credential-provider catalog and the block/tool catalog — which describe the
 * same integrations and must not disagree about who the group applies to.
 *
 * Server-only: `resolvePermissionGroupConfig` reads the database.
 */

/**
 * The human the principal acts as, or `undefined` when it names none. Never a
 * workspace key's creator, who is a bystander to every caller of that key.
 */
export function principalUserId(principal: Principal): string | undefined {
  if (principal.kind === 'session' || isUserCredentialPrincipal(principal)) {
    return principal.userId
  }
  if (principal.kind === 'delegated') return principal.subjectUserId
  return undefined
}

/**
 * Lowercased block types this principal may see in this workspace, or `null`
 * when nothing restricts them.
 *
 * The workspace's permission group and the grants that reach this principal
 * produce one allowlist, which is intersected with the deployment's
 * `ALLOWED_INTEGRATIONS`. For a workspace or organization API key, only the
 * workspace's own grants count. Any other principal with no user contributes no
 * permission-group half, leaving the deployment allowlist alone.
 *
 * Each half is successor-resolved *before* the intersection, so a group naming
 * `slack_v2` and a deployment naming `slack` still meet. Callers resolve the
 * type they test the same way.
 */
export async function allowedIntegrationTypes(
  principal: Principal,
  workspaceId: string
): Promise<ReadonlySet<string> | null> {
  const userId = principalUserId(principal)
  const isApiKey =
    principal.kind === 'workspace_api_key' || principal.kind === 'organization_api_key'
  const permissionConfig =
    userId || isApiKey
      ? await resolvePermissionGroupConfig(userId ?? null, workspaceId, undefined, {
          grants: userId !== undefined && principalHoldsGrants(principal, userId),
        })
      : null
  return intersectAccessControlAllowlists(
    permissionConfig?.allowedIntegrations ?? null,
    getAllowedIntegrationsFromEnv()
  )
}

/**
 * Organization catalogs apply the caller's account-level policy without resolving any workspace.
 * A principal with no user, or one standing in for its user, reads the organization's default
 * group alone.
 */
export async function allowedOrganizationIntegrationTypes(
  principal: Principal,
  organizationId: string
): Promise<ReadonlySet<string> | null> {
  const userId = resolvePrincipalSubjectUserId(principal)
  const config = await getUserPermissionConfigForOrganization(
    organizationId,
    userId && principalHoldsGrants(principal, userId) ? userId : null
  )
  return intersectAccessControlAllowlists(
    config?.allowedIntegrations ?? null,
    getAllowedIntegrationsFromEnv()
  )
}
