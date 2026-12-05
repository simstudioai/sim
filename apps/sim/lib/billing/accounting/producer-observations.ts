import { organization, usageLog } from '@sim/db/schema'
import { eq, inArray, sql } from 'drizzle-orm'
import type { OrganizationCreditPeriodContext } from '@/lib/billing/accounting/period-settlement'
import { BILLING_LOCK_TIMEOUT_MS, USAGE_LEDGER_STATEMENT_TIMEOUT_MS } from '@/lib/billing/constants'
import { recordUsage, type UsageLogSource } from '@/lib/billing/core/usage-log'
import { toDecimal } from '@/lib/billing/utils/decimal'
import { tryAcquireAdvisoryXactLock } from '@/lib/db/advisory-locks'
import type { DbTransaction } from '@/lib/db/types'

/** Signed immutable receipts retain incurred time and original sponsored terms without admission registration. */
export async function recordOriginalPeriodProducerUsage(
  tx: DbTransaction,
  input: {
    organizationId: string
    userId: string
    workspaceId?: string
    source: UsageLogSource
    model: string
    observations: Array<{ id: string; cost: number; occurredAt: string }>
    resolvePeriod: (startedAt: Date) => OrganizationCreditPeriodContext
  }
) {
  if (!input.observations.length || input.observations.length > 1000)
    throw new Error('Invalid producer receipt batch')
  const keys = input.observations.map((item) => `producer-cost:worker:${item.id}`)
  if (new Set(keys).size !== keys.length) throw new Error('Duplicate producer receipt identity')
  await tx.execute(
    sql`select set_config('lock_timeout', ${`${BILLING_LOCK_TIMEOUT_MS}ms`}, true), set_config('statement_timeout', ${`${USAGE_LEDGER_STATEMENT_TIMEOUT_MS}ms`}, true)`
  )
  // Globally unique event keys must serialize even when a conflicting caller names another payer.
  for (const key of [...keys].sort()) {
    if (!(await tryAcquireAdvisoryXactLock(tx, 'sponsored_usage_receipt', key)))
      throw new Error('Producer receipt is being recorded; retry the callback')
  }
  const [org] = await tx
    .select({ id: organization.id })
    .from(organization)
    .where(eq(organization.id, input.organizationId))
    .for('update')
  if (!org) throw new Error('Original accounting payer no longer exists')
  const existing = await tx.select().from(usageLog).where(inArray(usageLog.eventKey, keys))
  const byKey = new Map(existing.map((entry) => [entry.eventKey, entry]))
  const groups = new Map<
    string,
    {
      context: OrganizationCreditPeriodContext
      entries: Array<{ eventKey: string; cost: number; occurredAt: Date }>
    }
  >()
  let recorded = 0
  for (const observation of input.observations) {
    const cost = toDecimal(observation.cost)
    const occurredAt = new Date(observation.occurredAt)
    if (!cost.isFinite() || cost.isNegative() || !Number.isFinite(occurredAt.getTime()))
      throw new Error('Invalid authoritative producer receipt')
    const context = input.resolvePeriod(occurredAt)
    if (
      context.organizationId !== input.organizationId ||
      occurredAt < context.period.start ||
      occurredAt >= context.period.end
    )
      throw new Error('Original producer period does not match its accounting identity')
    const eventKey = `producer-cost:worker:${observation.id}`
    const previous = byKey.get(eventKey)
    if (previous) {
      const metadata = previous.metadata as Record<string, unknown> | null
      if (
        !cost.eq(previous.cost) ||
        previous.createdAt.getTime() !== occurredAt.getTime() ||
        previous.billingEntityType !== 'organization' ||
        previous.billingEntityId !== input.organizationId ||
        previous.userId !== input.userId ||
        previous.workspaceId !== (input.workspaceId ?? null) ||
        previous.source !== input.source ||
        metadata?.billingPeriodSource !== 'sponsorship' ||
        metadata?.accountingIdentity !== context.accountingIdentity ||
        previous.billingPeriodStart?.getTime() !== context.period.start.getTime() ||
        previous.billingPeriodEnd?.getTime() !== context.period.end.getTime()
      )
        throw new Error('Producer observation changed after settlement')
      continue
    }
    const key = `${context.accountingIdentity}:${context.period.start.toISOString()}`
    const group = groups.get(key) ?? { context, entries: [] }
    group.entries.push({ eventKey, cost: observation.cost, occurredAt })
    groups.set(key, group)
    recorded++
  }
  for (const { context, entries } of groups.values()) {
    await recordUsage({
      userId: input.userId,
      workspaceId: input.workspaceId,
      tx,
      billingEntity: { type: 'organization', id: input.organizationId },
      billingPeriod: { ...context.period, source: 'sponsorship' },
      sponsoredAccounting: context,
      entries: entries.map((entry) => ({
        ...entry,
        category: entry.cost === 0 ? 'model_unbilled' : 'model',
        source: input.source,
        description: input.model,
      })),
    })
  }
  return { recorded, periods: groups.size }
}
