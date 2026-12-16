import type { DbOrTx } from '@/lib/db/types'
import {
  capabilityDeniedBy,
  capabilityExemptsOrganizationAdmins,
  refuseCapability,
  type StaticPermissionGroupCapability,
} from '@/lib/permission-groups/capabilities'
import { resolvePermissionGroupConfig } from '@/lib/permission-groups/config-scope.server'
import {
  getEntitledOrganizationPermissionConfig,
  getUserPermissionConfigForOrganization,
} from '@/lib/permission-groups/resolve.server'
import {
  getWorkspaceWithOwner,
  isOrganizationAdminOrOwner,
} from '@/lib/workspaces/permissions/utils'

/**
 * Re-exported so a caller that gates inline reaches the decision, the refusal
 * sentence and the assertions through one module.
 */
export {
  capabilityDeniedBy,
  capabilityRefusal,
  capabilityWithheldFrom,
} from '@/lib/permission-groups/capabilities'

/**
 * Throws when `userId`'s group in `workspaceId` withholds `capability`.
 *
 * A no-op when no group governs the user, so a personal workspace or a
 * non-enterprise organization is unaffected. Pass `organizationId` when the
 * caller has already loaded the workspace. An explicit executor reads current
 * policy directly; otherwise both forms share the per-request memo.
 */
export async function assertWorkspaceCapability(
  userId: string,
  workspaceId: string,
  capability: StaticPermissionGroupCapability,
  organizationId?: string | null,
  executor?: DbOrTx
): Promise<void> {
  if (
    await isWorkspaceCapabilityWithheld(userId, workspaceId, capability, organizationId, executor)
  )
    refuseCapability(capability)
}

/**
 * Whether the capability is withheld, without throwing.
 *
 * For a caller that must answer rather than refuse — a raw handler rendering its
 * own response shape, or a policy that reports a structured decision.
 */
export async function isWorkspaceCapabilityWithheld(
  userId: string,
  workspaceId: string,
  capability: StaticPermissionGroupCapability,
  organizationId?: string | null,
  executor?: DbOrTx
): Promise<boolean> {
  const config = executor
    ? await resolvePermissionGroupConfig(userId, workspaceId, organizationId, executor)
    : await resolvePermissionGroupConfig(userId, workspaceId, organizationId)
  if (!capabilityDeniedBy(capability, config)) return false
  if (!capabilityExemptsOrganizationAdmins(capability)) return true

  /** Read only once the group has refused, so the common answer costs no extra query. */
  const owningOrganizationId =
    organizationId === undefined
      ? (await getWorkspaceWithOwner(workspaceId, { includeArchived: true, executor }))
          ?.organizationId
      : organizationId
  return !(
    owningOrganizationId &&
    (await isOrganizationAdminOrOwner(userId, owningOrganizationId, executor))
  )
}

/**
 * The organization-scoped counterpart of {@link isWorkspaceCapabilityWithheld}, answering for a
 * member: with no user to resolve, it applies no organization-admin exemption.
 *
 * Outside the per-request memo on purpose. That memo is keyed by user and
 * workspace, and this decision is keyed by organization alone, so sharing it
 * would need a second key vocabulary in the store. No request asks an
 * organization-scoped capability twice — every call site gates one
 * organization-level act — so the memo would never be hit. Key it if that
 * changes.
 */
export async function isOrganizationCapabilityWithheld(
  organizationId: string,
  capability: StaticPermissionGroupCapability
): Promise<boolean> {
  return capabilityDeniedBy(
    capability,
    await getUserPermissionConfigForOrganization(organizationId)
  )
}

/**
 * {@link isOrganizationCapabilityWithheld} for an organization whose regime the
 * caller has ALREADY established, reading the group on the given executor. That
 * establishment is the caller's obligation, not an optional one — see
 * {@link getEntitledOrganizationPermissionConfig}.
 */
export async function isEntitledOrganizationCapabilityWithheld(
  organizationId: string,
  capability: StaticPermissionGroupCapability,
  executor: DbOrTx
): Promise<boolean> {
  return capabilityDeniedBy(
    capability,
    await getEntitledOrganizationPermissionConfig(organizationId, executor)
  )
}
