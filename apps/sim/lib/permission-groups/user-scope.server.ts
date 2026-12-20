import {
  acquireOrganizationMutationLock,
  getUserOrganization,
} from '@/lib/billing/organizations/membership'
import type { DbTransaction } from '@/lib/db/types'
import {
  capabilityDeniedBy,
  type StaticPermissionGroupCapability,
} from '@/lib/permission-groups/capabilities'
import {
  isOrganizationCapabilityWithheld,
  isWorkspaceCapabilityWithheld,
} from '@/lib/permission-groups/capability-assertions'
import { acquirePermissionGroupOrgReadLock } from '@/lib/permission-groups/locks'
import { isOAuthClientDenied } from '@/lib/permission-groups/oauth-client-access'
import { getUserPermissionConfigForOrganization } from '@/lib/permission-groups/resolve.server'

/**
 * Whether the group governing `userId` withholds `capability`, for an action
 * that may or may not name a workspace.
 *
 * A workspace-scoped action is governed by the group targeting that workspace.
 * A user-global one — a CLI login with no workspace, an OAuth grant — falls
 * back to the organization's default group, plus the person's grants that apply
 * everywhere, rather than going ungoverned, which would leave the narrower scope
 * as the unguarded one. Not for creating a
 * personal API key, which also counts groups naming the person: use
 * `personalKeyScopesRefusal`.
 *
 * It restates no capability of its own — each caller names the one it
 * enforces, and carries the `permission-group-enforced:` annotation for it.
 *
 * Not in `capability-assertions.ts` on purpose: reading the caller's
 * organization membership reaches the billing graph, and that module is a
 * guarded root of `check:application-graph` precisely so the authorization
 * funnel never loads it.
 */
export async function isCapabilityWithheldForUser(
  userId: string,
  capability: StaticPermissionGroupCapability,
  options: { grants: boolean; workspaceId?: string }
): Promise<boolean> {
  if (options.workspaceId)
    return isWorkspaceCapabilityWithheld(userId, options.workspaceId, capability, {
      grants: options.grants,
    })

  const membership = await getUserOrganization(userId)
  if (!membership?.organizationId) return false
  return isOrganizationCapabilityWithheld(
    membership.organizationId,
    options.grants ? userId : null,
    capability
  )
}

/**
 * {@link isCapabilityWithheldForUser} for a user-global act made in `tx`, held
 * until it commits. It takes the person's organization mutation lock shared,
 * then that organization's permission-group lock shared (the order every group
 * and membership writer takes them), so neither a move to another organization
 * nor a group change can land between this decision and the caller's write.
 * Call it before taking any other advisory lock in `tx`.
 *
 * A membership that changed before the lock was granted refuses rather than
 * deciding: locking the new organization after the old one could deadlock with
 * the move itself, and a retry decides against where the person is now.
 */
export async function isCapabilityWithheldForUserInTx(
  tx: DbTransaction,
  userId: string,
  capability: StaticPermissionGroupCapability,
  options: { grants: boolean }
): Promise<boolean> {
  const organizationId = (await getUserOrganization(userId, tx))?.organizationId
  if (!organizationId) return false
  await acquireOrganizationMutationLock(tx, organizationId, 'shared')
  if ((await getUserOrganization(userId, tx))?.organizationId !== organizationId) return true
  await acquirePermissionGroupOrgReadLock(tx, organizationId)
  return capabilityDeniedBy(
    capability,
    await getUserPermissionConfigForOrganization(organizationId, options.grants ? userId : null, tx)
  )
}

/**
 * Whether `userId`'s account-level config (the organization's default group plus
 * their grants that apply everywhere) refuses the OAuth app `clientId`, for an
 * authorization or a token that names no workspace. Each
 * request is rechecked against the group that governs what it reaches.
 */
export async function isOAuthClientWithheldForUser(
  userId: string,
  clientId: string
): Promise<boolean> {
  const membership = await getUserOrganization(userId)
  if (!membership?.organizationId) return false
  return isOAuthClientDenied(
    await getUserPermissionConfigForOrganization(membership.organizationId, userId),
    clientId
  )
}
