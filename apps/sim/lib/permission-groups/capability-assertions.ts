import type { DbOrTx } from '@/lib/db/types'
import {
  capabilityDeniedBy,
  refuseCapability,
  type StaticPermissionGroupCapability,
} from '@/lib/permission-groups/capabilities'
import { resolvePermissionGroupAccess } from '@/lib/permission-groups/config-scope.server'
import { withNamedAttempt } from '@/lib/permission-groups/exemption-audit'
import { isRefused, type PermissionAccess } from '@/lib/permission-groups/exemption-use.server'
import {
  getEntitledOrganizationPermissionAccess,
  getUserPermissionConfigForOrganization,
  type PermissionResolutionOptions,
} from '@/lib/permission-groups/resolve.server'

/**
 * Re-exported so a caller that gates inline reaches the decision, the refusal
 * sentence and the assertions through one module.
 */
export { capabilityDeniedBy, capabilityRefusal } from '@/lib/permission-groups/capabilities'

/** Whose grants count, and the workspace's organization when the caller already loaded it. */
interface WorkspaceCapabilityOptions extends PermissionResolutionOptions {
  organizationId?: string | null
}

interface WorkspaceGateOptions extends WorkspaceCapabilityOptions {
  /**
   * What the person is doing, for a gate that refuses it outside any application operation. An
   * exemption that lets them past is then recorded under this name; without it nothing is.
   */
  attempt?: string
}

/**
 * Whether a gate that refuses must refuse `capability`. When only the person's exemption lets it
 * through, that is noted ({@link isRefused}), so a check that merely decides what to show asks
 * {@link capabilityDeniedBy} instead.
 */
export function isCapabilityRefused(
  capability: StaticPermissionGroupCapability,
  access: PermissionAccess
): boolean {
  return isRefused(access, capability, (config) => capabilityDeniedBy(capability, config))
}

/** {@link isCapabilityRefused} as the refusal itself. */
export function requireCapabilityAllowed(
  capability: StaticPermissionGroupCapability,
  access: PermissionAccess
): void {
  if (isCapabilityRefused(capability, access)) refuseCapability(capability)
}

/**
 * Throws when the group governing `workspaceId` withholds `capability`, counting `userId`'s
 * grants when `grants` says they are the person acting. `null` for `userId` is a caller with no
 * person, such as a workspace API key: the group applies alone.
 *
 * A no-op when no group governs the user, so a personal workspace or a
 * non-enterprise organization is unaffected. An explicit executor reads current
 * policy directly; otherwise both forms share the per-request memo.
 */
export async function assertWorkspaceCapability(
  userId: string | null,
  workspaceId: string,
  capability: StaticPermissionGroupCapability,
  options: WorkspaceCapabilityOptions,
  executor?: DbOrTx
): Promise<void> {
  const access = await resolvePermissionGroupAccess(
    userId,
    workspaceId,
    options.organizationId,
    { grants: options.grants },
    executor
  )
  requireCapabilityAllowed(capability, access)
}

/**
 * Whether the capability is withheld, without throwing.
 *
 * For a caller that must answer rather than refuse — a raw handler rendering its
 * own response shape, or a policy that reports a structured decision.
 */
export async function isWorkspaceCapabilityWithheld(
  userId: string | null,
  workspaceId: string,
  capability: StaticPermissionGroupCapability,
  options: WorkspaceGateOptions
): Promise<boolean> {
  const access = await resolvePermissionGroupAccess(userId, workspaceId, options.organizationId, {
    grants: options.grants,
  })
  if (options.attempt === undefined) return capabilityDeniedBy(capability, access.config)
  return withNamedAttempt(options.attempt, () => isCapabilityRefused(capability, access))
}

/**
 * The organization-scoped counterpart of {@link isWorkspaceCapabilityWithheld}, decided by
 * `userId`'s account-level config: the default group plus their grants that apply everywhere.
 * `null` asks about the organization with no person behind the act: the default group alone.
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
  userId: string | null,
  capability: StaticPermissionGroupCapability
): Promise<boolean> {
  return capabilityDeniedBy(
    capability,
    await getUserPermissionConfigForOrganization(organizationId, userId)
  )
}

/**
 * {@link isOrganizationCapabilityWithheld} for an organization whose regime the
 * caller has ALREADY established, reading the group on the given executor. That
 * establishment is the caller's obligation, not an optional one — see
 * {@link getEntitledOrganizationPermissionAccess}. Its answer refuses, so an exemption that lets
 * the person through is noted.
 */
export async function isEntitledOrganizationCapabilityWithheld(
  organizationId: string,
  userId: string | null,
  capability: StaticPermissionGroupCapability,
  executor: DbOrTx
): Promise<boolean> {
  return isCapabilityRefused(
    capability,
    await getEntitledOrganizationPermissionAccess(organizationId, userId, executor)
  )
}
