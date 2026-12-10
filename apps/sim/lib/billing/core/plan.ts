import { db } from '@sim/db'
import { member, organization, subscription, subscriptionSponsorship } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { chunkArray } from '@sim/utils/helpers'
import { and, eq, getTableColumns, inArray } from 'drizzle-orm'
import {
  checkEnterprisePlan,
  checkProPlan,
  checkTeamPlan,
  ENTITLED_SUBSCRIPTION_STATUSES,
} from '@/lib/billing/subscriptions/utils'
import type { DbClient, DbOrTx } from '@/lib/db/types'

const logger = createLogger('PlanLookup')

export type HighestPrioritySubscription = Awaited<ReturnType<typeof getHighestPrioritySubscription>>

interface GetHighestPrioritySubscriptionOptions {
  onError?: 'return-null' | 'throw'
  /** Primary/replica client or a caller-owned enforcement transaction. */
  executor?: DbClient | DbOrTx
}

function pickHighestPrioritySubscription<TSubscription>(
  subscriptions: TSubscription[],
  predicates: Array<(subscription: TSubscription) => boolean>
): TSubscription | null {
  for (const predicate of predicates) {
    const match = subscriptions.find(predicate)
    if (match) return match
  }

  return null
}

export async function getHighestPriorityPersonalSubscription(
  userId: string,
  options: GetHighestPrioritySubscriptionOptions = {}
) {
  const { onError = 'return-null', executor = db } = options
  try {
    const rows = await executor
      .select()
      .from(subscription)
      .where(
        and(
          eq(subscription.referenceId, userId),
          inArray(subscription.status, ENTITLED_SUBSCRIPTION_STATUSES)
        )
      )
    // Only an organization is ever sponsored.
    const personalSubs = rows.map((row) => ({ ...row, sponsorship: null }))

    return pickHighestPrioritySubscription(personalSubs, [
      checkEnterprisePlan,
      checkTeamPlan,
      checkProPlan,
    ])
  } catch (error) {
    logger.error('Error getting highest priority personal subscription', { error, userId })
    if (onError === 'throw') {
      throw error
    }
    return null
  }
}

/**
 * Get the highest priority paid subscription for a user.
 *
 * Selection order:
 *   1. Plan tier: Enterprise > Team > Pro > Free
 *   2. Within the same tier, **org-scoped subs beat personally-scoped subs**.
 *
 * The tie-break matters because a user can legitimately hold both scopes
 * at once — e.g. they accepted an org invite while their own personal Pro
 * is still in its `cancelAtPeriodEnd` grace window. In that case the org
 * is already paying for their usage, so pooled resources should win over
 * the runoff personal sub; otherwise usage, credits, and rate limits would
 * leak onto the user's row until the next billing cycle.
 */
export async function getHighestPrioritySubscription(
  userId: string,
  options: GetHighestPrioritySubscriptionOptions = {}
) {
  const { onError = 'return-null', executor = db } = options
  try {
    const entitled = inArray(subscription.status, ENTITLED_SUBSCRIPTION_STATUSES)
    const [personalRows, orgSubs] = await Promise.all([
      executor
        .select()
        .from(subscription)
        .where(and(eq(subscription.referenceId, userId), entitled)),
      // The `organization` join keeps orphaned memberships from contributing a subscription.
      executor
        .select({ ...getTableColumns(subscription), sponsorship: subscriptionSponsorship })
        .from(member)
        .innerJoin(organization, eq(organization.id, member.organizationId))
        .innerJoin(subscription, eq(subscription.referenceId, organization.id))
        .leftJoin(
          subscriptionSponsorship,
          eq(subscriptionSponsorship.subscriptionId, subscription.id)
        )
        .where(and(eq(member.userId, userId), entitled)),
    ])
    // Only an organization is ever sponsored.
    const personalSubs = personalRows.map((row) => ({ ...row, sponsorship: null }))

    return pickUserSubscription(orgSubs, personalSubs)
  } catch (error) {
    logger.error('Error getting highest priority subscription', { error, userId })
    if (onError === 'throw') {
      throw error
    }
    return null
  }
}

/** The tier order and org-over-personal tie-break {@link getHighestPrioritySubscription} documents. */
function pickUserSubscription<TSubscription>(
  orgSubs: TSubscription[],
  personalSubs: TSubscription[]
): TSubscription | null {
  if (personalSubs.length === 0 && orgSubs.length === 0) return null
  return pickHighestPrioritySubscription(
    [...orgSubs, ...personalSubs],
    [checkEnterprisePlan, checkTeamPlan, checkProPlan]
  )
}

/** Users one batched lookup reads per statement: keeps its bind parameters far under the limit. */
const SUBSCRIPTION_LOOKUP_CHUNK_SIZE = 1_000

function selectPersonalSubscriptions(executor: DbClient | DbOrTx, userIds: string[]) {
  return executor
    .select()
    .from(subscription)
    .where(
      and(
        inArray(subscription.referenceId, userIds),
        inArray(subscription.status, ENTITLED_SUBSCRIPTION_STATUSES)
      )
    )
}

/** The `organization` join keeps orphaned memberships from contributing a subscription. */
function selectMemberOrganizationSubscriptions(executor: DbClient | DbOrTx, userIds: string[]) {
  return executor
    .select({
      ...getTableColumns(subscription),
      sponsorship: subscriptionSponsorship,
      memberUserId: member.userId,
    })
    .from(member)
    .innerJoin(organization, eq(organization.id, member.organizationId))
    .innerJoin(subscription, eq(subscription.referenceId, organization.id))
    .leftJoin(subscriptionSponsorship, eq(subscriptionSponsorship.subscriptionId, subscription.id))
    .where(
      and(
        inArray(member.userId, userIds),
        inArray(subscription.status, ENTITLED_SUBSCRIPTION_STATUSES)
      )
    )
}

function groupBy<TRow>(rows: TRow[], keyOf: (row: TRow) => string, into: Map<string, TRow[]>) {
  for (const row of rows) {
    const key = keyOf(row)
    const group = into.get(key)
    if (group) group.push(row)
    else into.set(key, [row])
  }
}

/**
 * {@link getHighestPrioritySubscription} for many users, two statements per
 * {@link SUBSCRIPTION_LOOKUP_CHUNK_SIZE} users, keyed by user id. A user with no entitled
 * subscription maps to `null`, and so does every user when the read fails under the default
 * `onError`.
 */
export async function getHighestPrioritySubscriptionsByUser(
  userIds: readonly string[],
  options: GetHighestPrioritySubscriptionOptions = {}
): Promise<Map<string, HighestPrioritySubscription>> {
  const { onError = 'return-null', executor = db } = options
  const byUser = new Map<string, HighestPrioritySubscription>(userIds.map((id) => [id, null]))
  if (byUser.size === 0) return byUser
  const ids = [...byUser.keys()]
  try {
    const personalByUser = new Map<
      string,
      Awaited<ReturnType<typeof selectPersonalSubscriptions>>
    >()
    const orgByUser = new Map<
      string,
      Awaited<ReturnType<typeof selectMemberOrganizationSubscriptions>>
    >()
    for (const chunk of chunkArray(ids, SUBSCRIPTION_LOOKUP_CHUNK_SIZE)) {
      const [personalRows, orgRows] = await Promise.all([
        selectPersonalSubscriptions(executor, chunk),
        selectMemberOrganizationSubscriptions(executor, chunk),
      ])
      groupBy(personalRows, (row) => row.referenceId, personalByUser)
      groupBy(orgRows, (row) => row.memberUserId, orgByUser)
    }
    for (const userId of ids) {
      // Only an organization is ever sponsored.
      const personalSubs = (personalByUser.get(userId) ?? []).map((row) => ({
        ...row,
        sponsorship: null,
      }))
      const orgSubs = (orgByUser.get(userId) ?? []).map(({ memberUserId, ...orgSub }) => orgSub)
      byUser.set(userId, pickUserSubscription(orgSubs, personalSubs))
    }
    return byUser
  } catch (error) {
    logger.error('Error getting highest priority subscriptions', { error, userIds: ids })
    if (onError === 'throw') {
      throw error
    }
    return new Map(ids.map((id) => [id, null]))
  }
}
