import { db, isPrimaryPoolClient } from '@sim/db'
import { member, organization, user } from '@sim/db/schema'
import { eq } from 'drizzle-orm'
import { LRUCache } from 'lru-cache'
import { isOrganizationFeatureEntitled } from '@/lib/billing/core/subscription'
import type { DbOrTx } from '@/lib/db/types'

/** How long an organization's two-factor requirement is served from process memory. */
export const TWO_FACTOR_POLICY_CACHE_TTL_MS = 60 * 1000

/**
 * Read on every session read, so it is cached per organization. The ceiling is a memory backstop:
 * exceeding it only costs the indexed single-row read again.
 */
const requirementCache = new LRUCache<string, boolean>({
  max: 20_000,
  ttl: TWO_FACTOR_POLICY_CACHE_TTL_MS,
})

/**
 * Whether an organization requires its members to use two-factor authentication, read from the
 * database. On Sim Cloud the stored setting enforces only while the organization is on Enterprise,
 * the plan that shows the setting: an organization that downgrades stops enforcing rather than
 * being held to a setting its administrators can no longer see or turn off. Self-hosted
 * deployments always enforce it.
 *
 * A failed entitlement read throws rather than answering "not required": a permissive answer
 * would let a sign-in skip enrollment.
 */
async function readTwoFactorRequirement(
  organizationId: string | null | undefined,
  executor: DbOrTx
): Promise<boolean> {
  if (!organizationId) return false

  const [row] = await executor
    .select({ requireTwoFactor: organization.requireTwoFactor })
    .from(organization)
    .where(eq(organization.id, organizationId))
    .limit(1)

  return (
    row?.requireTwoFactor === true &&
    (await isOrganizationFeatureEntitled(organizationId, true, executor, { onError: 'throw' }))
  )
}

/**
 * {@link readTwoFactorRequirement} through a per-process cache, for the check that runs on every
 * session read. A requirement turned on reaches it within the TTL on other instances; sign-in and
 * second-factor changes read fresh through {@link getTwoFactorState} instead.
 */
export async function isTwoFactorRequiredForOrganization(
  organizationId: string | null | undefined,
  executor: DbOrTx = db
): Promise<boolean> {
  if (!organizationId) return false

  /** Uncommitted reads must neither consume nor populate the shared cache. */
  const cached = isPrimaryPoolClient(executor) ? requirementCache.get(organizationId) : undefined
  if (cached !== undefined) return cached

  const required = await readTwoFactorRequirement(organizationId, executor)
  if (isPrimaryPoolClient(executor)) requirementCache.set(organizationId, required)
  return required
}

/**
 * Drops this process's copy. Other instances keep theirs until the TTL expires; the session
 * revocation that accompanies turning the requirement on is what takes effect at once.
 */
export function invalidateTwoFactorPolicyCache(organizationId: string): void {
  requirementCache.delete(organizationId)
}

export interface TwoFactorState {
  /** Whether sign-in asks this user for a code. */
  enabled: boolean
  /** Whether the user's organization requires two-factor authentication. */
  required: boolean
}

/**
 * Reads a user's two-factor state fresh from the database, the organization's requirement
 * included. Used where a session is being created, a sign-in challenged or a second factor
 * changed, where a cached answer from before an administrator turned the requirement on would let
 * a member through without enrolling. Users belong to at most one organization, the same
 * assumption every other membership policy makes.
 */
export async function getTwoFactorState(
  userId: string,
  executor: DbOrTx = db
): Promise<TwoFactorState> {
  const [row] = await executor
    .select({ enabled: user.twoFactorEnabled, organizationId: member.organizationId })
    .from(user)
    .leftJoin(member, eq(member.userId, user.id))
    .where(eq(user.id, userId))
    .limit(1)

  return {
    enabled: row?.enabled === true,
    required: await readTwoFactorRequirement(row?.organizationId, executor),
  }
}

/** Whether the user must enroll before they may hold a session. */
export function needsTwoFactorSetup(state: TwoFactorState): boolean {
  return state.required && !state.enabled
}
