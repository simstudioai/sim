import type { DbOrTx } from '@/lib/db/types'
import {
  capabilityDeniedBy,
  refuseCapability,
  type StaticPermissionGroupCapability,
} from '@/lib/permission-groups/capabilities'
import { resolvePermissionGroupConfig } from '@/lib/permission-groups/config-scope.server'
import type { ActingSubject } from '@/lib/permission-groups/governed-subject'
import {
  getEntitledOrganizationPermissionConfig,
  getUserPermissionConfigForOrganization,
} from '@/lib/permission-groups/resolve.server'

/**
 * Re-exported so a caller that gates inline reaches the decision, the refusal
 * sentence and the assertions through one module.
 */
export { capabilityDeniedBy, capabilityRefusal } from '@/lib/permission-groups/capabilities'

interface WorkspaceCapabilityOptions {
  /** The workspace's organization, when the caller already loaded it. */
  organizationId?: string | null
}

/**
 * Throws when the group governing `workspaceId` withholds `capability` from `subject`.
 *
 * A no-op when no group governs the user, so a personal workspace or a
 * non-enterprise organization is unaffected. An explicit executor reads current
 * policy directly; otherwise both forms share the per-request memo.
 */
export async function assertWorkspaceCapability(
  subject: ActingSubject,
  workspaceId: string,
  capability: StaticPermissionGroupCapability,
  options: WorkspaceCapabilityOptions = {},
  executor?: DbOrTx
): Promise<void> {
  const config = await resolvePermissionGroupConfig(
    subject,
    workspaceId,
    options.organizationId,
    executor
  )
  if (capabilityDeniedBy(capability, config)) refuseCapability(capability)
}

/**
 * Whether the capability is withheld, without throwing.
 *
 * For a caller that must answer rather than refuse — a raw handler rendering its
 * own response shape, or a policy that reports a structured decision.
 */
export async function isWorkspaceCapabilityWithheld(
  subject: ActingSubject,
  workspaceId: string,
  capability: StaticPermissionGroupCapability,
  options: WorkspaceCapabilityOptions = {}
): Promise<boolean> {
  return capabilityDeniedBy(
    capability,
    await resolvePermissionGroupConfig(subject, workspaceId, options.organizationId)
  )
}

/**
 * The organization-scoped counterpart of {@link isWorkspaceCapabilityWithheld}, decided by
 * the subject's account-level config: the default group plus their grants that apply everywhere.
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
  subject: ActingSubject,
  capability: StaticPermissionGroupCapability
): Promise<boolean> {
  return capabilityDeniedBy(
    capability,
    await getUserPermissionConfigForOrganization(organizationId, subject)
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
  subject: ActingSubject,
  capability: StaticPermissionGroupCapability,
  executor: DbOrTx
): Promise<boolean> {
  return capabilityDeniedBy(
    capability,
    await getEntitledOrganizationPermissionConfig(organizationId, subject, executor)
  )
}
