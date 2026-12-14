import { db, isPrimaryPoolClient } from '@sim/db'
import { member, organization, user } from '@sim/db/schema'
import { and, eq, sql } from 'drizzle-orm'
import { LRUCache } from 'lru-cache'
import { isOrganizationFeatureEntitled } from '@/lib/billing/core/subscription'
import type { DbOrTx } from '@/lib/db/types'

/** How long an organization's two-factor requirement is served from process memory. */
const TWO_FACTOR_POLICY_CACHE_TTL_MS = 60 * 1000

/**
 * Read on every session read, so it is cached per organization. The ceiling is a memory backstop:
 * exceeding it only costs the indexed single-row read again.
 */
const requirementCache = new LRUCache<string, boolean>({
  max: 20_000,
  ttl: TWO_FACTOR_POLICY_CACHE_TTL_MS,
})

/**
 * Whether a stored requirement enforces. On Sim Cloud it does only while the organization is on
 * Enterprise, the plan that shows the setting: an organization that downgrades stops enforcing
 * rather than being held to a setting its administrators can no longer see or turn off.
 * Self-hosted deployments always enforce it.
 *
 * A failed entitlement read throws rather than answering "not required": a permissive answer
 * would let a sign-in skip enrollment.
 */
async function enforcesRequirement(
  organizationId: string,
  requireTwoFactor: boolean,
  executor: DbOrTx
): Promise<boolean> {
  return (
    requireTwoFactor &&
    (await isOrganizationFeatureEntitled(organizationId, true, executor, { onError: 'throw' }))
  )
}

/**
 * Whether an organization requires its members to use two-factor authentication, through a
 * per-process cache, for the check that runs on every session read. A requirement turned on
 * reaches it within the TTL on other instances; sign-in and second-factor changes read fresh
 * through {@link getTwoFactorState} instead.
 */
export async function isTwoFactorRequiredForOrganization(
  organizationId: string | null | undefined,
  executor: DbOrTx = db
): Promise<boolean> {
  if (!organizationId) return false

  /** Uncommitted reads must neither consume nor populate the shared cache. */
  const cached = isPrimaryPoolClient(executor) ? requirementCache.get(organizationId) : undefined
  if (cached !== undefined) return cached

  const [row] = await executor
    .select({ requireTwoFactor: organization.requireTwoFactor })
    .from(organization)
    .where(eq(organization.id, organizationId))
    .limit(1)
  const required = await enforcesRequirement(
    organizationId,
    row?.requireTwoFactor === true,
    executor
  )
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
 * a member through without enrolling. Users belong to at most one team organization, the same
 * assumption every other membership policy makes; a personal organization never requires it.
 */
export async function getTwoFactorState(
  userId: string,
  executor: DbOrTx = db
): Promise<TwoFactorState> {
  const [row] = await executor
    .select({
      enabled: user.twoFactorEnabled,
      organizationId: organization.id,
      requireTwoFactor: organization.requireTwoFactor,
    })
    .from(user)
    .leftJoin(member, eq(member.userId, user.id))
    .leftJoin(
      organization,
      and(eq(organization.id, member.organizationId), eq(organization.kind, 'team'))
    )
    .where(eq(user.id, userId))
    .orderBy(sql`${organization.id} nulls last`)
    .limit(1)

  return {
    enabled: row?.enabled === true,
    required: row?.organizationId
      ? await enforcesRequirement(row.organizationId, row.requireTwoFactor === true, executor)
      : false,
  }
}

/** Whether the user must enroll before they may hold a session. */
export function needsTwoFactorSetup(state: TwoFactorState): boolean {
  return state.required && !state.enabled
}
