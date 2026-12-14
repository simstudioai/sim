import { db, isPrimaryPoolClient } from '@sim/db'
import { member, organization } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { and, eq } from 'drizzle-orm'
import { LRUCache } from 'lru-cache'
import type { DbOrTx } from '@/lib/db/types'

const logger = createLogger('SecurityPolicy')

/** How long a user's resolved organization membership is served from process memory. */
const MEMBERSHIP_CACHE_TTL_MS = 60 * 1000

/**
 * Wraps the value in an object because `LRUCache` cannot store `null`, and a
 * non-member is exactly what `null` means here.
 *
 * Keyed by user: one entry per user who authenticated on the process, released
 * by the TTL or an explicit join/leave invalidation.
 */
interface MembershipCacheEntry {
  organizationId: string | null
}

const membershipCache = new LRUCache<string, MembershipCacheEntry>({
  max: 100_000,
  ttl: MEMBERSHIP_CACHE_TTL_MS,
})

/**
 * Negative (non-member) membership results use a much shorter TTL than
 * positive ones: a user's cached `null` would otherwise let them dodge a new
 * org's policy for the full TTL after joining through ANY path — including
 * ones outside this codebase (Better Auth SSO JIT provisioning). Positive
 * results change only through leave/transfer, which invalidate explicitly.
 */
export const NEGATIVE_MEMBERSHIP_CACHE_TTL_MS = 15 * 1000

/**
 * The TTL a membership result is cached under. Named rather than inlined at the
 * `set` call because the asymmetry is a security property, not a tuning knob:
 * collapsing it to one value would silently restore the dodge the short
 * negative TTL exists to close.
 */
export function membershipCacheTtlMs(organizationId: string | null): number {
  return organizationId ? MEMBERSHIP_CACHE_TTL_MS : NEGATIVE_MEMBERSHIP_CACHE_TTL_MS
}

/** Drops the cached membership for a user (call when they join/leave an org). */
export function invalidateMembershipCache(userId: string): void {
  membershipCache.delete(userId)
}

/**
 * Resolves the team org a user belongs to, served from a short TTL cache. A user belongs to at
 * most one organization; a personal one holds no security policy, so it reads as none. Org
 * security policies govern MEMBERS, not just sessions that happen to carry an
 * `activeOrganizationId` — a session created before the user joined an org has none, and without
 * this fallback such sessions would dodge the org's policies.
 */
export async function getMemberOrganizationId(
  userId: string | null | undefined,
  executor: DbOrTx = db
): Promise<string | null> {
  if (!userId) return null

  /** A transaction may have just created or moved the membership; shared cache entries cannot see it. */
  const cached = isPrimaryPoolClient(executor) ? membershipCache.get(userId) : undefined
  if (cached) return cached.organizationId

  try {
    const [row] = await executor
      .select({ organizationId: member.organizationId })
      .from(member)
      .innerJoin(organization, eq(organization.id, member.organizationId))
      .where(and(eq(member.userId, userId), eq(organization.kind, 'team')))
      .limit(1)

    const organizationId = row?.organizationId ?? null
    if (isPrimaryPoolClient(executor)) {
      membershipCache.set(userId, { organizationId }, { ttl: membershipCacheTtlMs(organizationId) })
    }
    return organizationId
  } catch (error) {
    logger.error('Failed to resolve org membership; treating session as org-less', {
      userId,
      error,
    })
    return null
  }
}
