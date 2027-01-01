import {
  acquireOrganizationMutationLock,
  getUserOrganization,
} from '@/lib/billing/organizations/membership'
import type { DbTransaction } from '@/lib/db/types'
import type { StaticPermissionGroupCapability } from '@/lib/permission-groups/capabilities'
import { isCapabilityRefused } from '@/lib/permission-groups/capability-assertions'
import { resolvePermissionGroupAccess } from '@/lib/permission-groups/config-scope.server'
import { withNamedAttempt } from '@/lib/permission-groups/exemption-audit'
import { acquirePermissionGroupOrgReadLock } from '@/lib/permission-groups/locks'
import { isOAuthClientRefused } from '@/lib/permission-groups/oauth-client-access'
import { getUserPermissionAccessForOrganization } from '@/lib/permission-groups/resolve.server'

/**
 * Whether the group governing `userId` withholds `capability`, for an action
 * that may or may not name a workspace.
 *
 * A workspace-scoped action is governed by the group targeting that workspace.
 * A user-global one — a CLI login with no workspace, an OAuth grant — falls
 * back to the organization's default group, plus the person's grants that apply
 * everywhere, rather than going ungoverned, which would leave the narrower scope
 * as the unguarded one. Not for creating a personal API key, which also decides
 * Search API: use `personalKeyScopesRefusal`.
 *
 * A person exempt from their group is let through, and the operation in progress is told of it. A
 * gate outside any operation names its `attempt`, which is then recorded. A caller that only
 * reports the answer asks inside `withoutExemptionListener`.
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
  options: { grants: boolean; workspaceId?: string; attempt?: string }
): Promise<boolean> {
  if (options.workspaceId) {
    const access = await resolvePermissionGroupAccess(userId, options.workspaceId, undefined, {
      grants: options.grants,
    })
    return withNamedAttempt(options.attempt, () => isCapabilityRefused(capability, access))
  }

  const membership = await getUserOrganization(userId)
  if (!membership?.organizationId) return false
  const access = await getUserPermissionAccessForOrganization(
    membership.organizationId,
    options.grants ? userId : null
  )
  return withNamedAttempt(options.attempt, () => isCapabilityRefused(capability, access))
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
  options: { grants: boolean; attempt?: string }
): Promise<boolean> {
  const organizationId = (await getUserOrganization(userId, tx))?.organizationId
  if (!organizationId) return false
  await acquireOrganizationMutationLock(tx, organizationId, 'shared')
  if ((await getUserOrganization(userId, tx))?.organizationId !== organizationId) return true
  await acquirePermissionGroupOrgReadLock(tx, organizationId)
  const access = await getUserPermissionAccessForOrganization(
    organizationId,
    options.grants ? userId : null,
    tx
  )
  return withNamedAttempt(options.attempt, () => isCapabilityRefused(capability, access))
}

/**
 * Whether `userId`'s account-level config (the organization's default group plus
 * their grants that apply everywhere) refuses the OAuth app `clientId`, for an
 * authorization or a token that names no workspace. Each
 * request is rechecked against the group that governs what it reaches.
 */
export async function isOAuthClientWithheldForUser(
  userId: string,
  clientId: string,
  options: { attempt?: string } = {}
): Promise<boolean> {
  const membership = await getUserOrganization(userId)
  if (!membership?.organizationId) return false
  const access = await getUserPermissionAccessForOrganization(membership.organizationId, userId)
  return withNamedAttempt(options.attempt, () => isOAuthClientRefused(access, clientId))
}
