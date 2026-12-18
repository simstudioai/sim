import { mapWithConcurrency } from '@sim/utils/concurrency'
import type { DbOrTx } from '@/lib/db/types'
import {
  capabilityDeniedBy,
  refuseCapability,
  type StaticPermissionGroupCapability,
} from '@/lib/permission-groups/capabilities'
import { resolvePermissionGroupConfig } from '@/lib/permission-groups/config-scope.server'
import {
  getEntitledOrganizationPermissionConfig,
  getUserPermissionConfigForOrganization,
  listGroupTargetedWorkspaceIds,
} from '@/lib/permission-groups/resolve.server'

/**
 * Re-exported so a caller that gates inline reaches the decision, the refusal
 * sentence and the assertions through one module.
 */
export { capabilityDeniedBy, capabilityRefusal } from '@/lib/permission-groups/capabilities'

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
  const config = executor
    ? await resolvePermissionGroupConfig(userId, workspaceId, organizationId, executor)
    : await resolvePermissionGroupConfig(userId, workspaceId, organizationId)
  if (capabilityDeniedBy(capability, config)) refuseCapability(capability)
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
  organizationId?: string | null
): Promise<boolean> {
  return capabilityDeniedBy(
    capability,
    await resolvePermissionGroupConfig(userId, workspaceId, organizationId)
  )
}

/** How many group-targeted workspaces {@link listWorkspacesWithholdingCapability} resolves at once. */
const TARGETED_WORKSPACE_CONCURRENCY = 8

/**
 * Which of `workspaceIds`, all in `organizationId`, withhold `capability` from `userId`: the same
 * answer {@link isWorkspaceCapabilityWithheld} gives for each. Only the workspaces a non-default
 * group targets are resolved one by one; the default group decides every other workspace at once,
 * so the cost follows the groups rather than the number of workspaces.
 */
export async function listWorkspacesWithholdingCapability(
  userId: string,
  organizationId: string,
  workspaceIds: readonly string[],
  capability: StaticPermissionGroupCapability
): Promise<Set<string>> {
  const [withheldByDefault, targeted] = await Promise.all([
    isOrganizationCapabilityWithheld(organizationId, capability),
    listGroupTargetedWorkspaceIds(organizationId, workspaceIds),
  ])
  const withheld = new Set(
    withheldByDefault ? workspaceIds.filter((workspaceId) => !targeted.has(workspaceId)) : []
  )
  await mapWithConcurrency([...targeted], TARGETED_WORKSPACE_CONCURRENCY, async (workspaceId) => {
    if (await isWorkspaceCapabilityWithheld(userId, workspaceId, capability, organizationId))
      withheld.add(workspaceId)
  })
  return withheld
}

/**
 * The organization-scoped counterpart of {@link isWorkspaceCapabilityWithheld}.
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
