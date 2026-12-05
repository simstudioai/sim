import { emailCreditGrant, organization, usageCreditEntry } from '@sim/db/schema'
import { generateId } from '@sim/utils/id'
import { and, asc, eq, gt, sql } from 'drizzle-orm'
import { Decimal, toDecimal } from '@/lib/billing/utils/decimal'
import type { DbTransaction } from '@/lib/db/types'

/**
 * Debits usage credit in the settlement's transaction. The existing settlement marker owns
 * replay protection. Lock order stays user_stats (when applicable), organization, then grants.
 * Ordinary purchases/legacy credit are the residual after outstanding grants, never backfilled.
 */
export async function debitOrganizationCredits(
  tx: DbTransaction,
  organizationId: string,
  requested: string | number,
  source: 'threshold' | 'cycle_close' | 'final_settlement' | 'sponsored_period'
): Promise<string> {
  const request = toDecimal(requested)
  if (!request.isFinite() || request.isNegative()) throw new Error('Invalid credit debit')
  const [org] = await tx
    .select({ balance: organization.creditBalance })
    .from(organization)
    .where(eq(organization.id, organizationId))
    .for('update')
    .limit(1)
  if (!org) throw new Error('Organization not found during credit settlement')
  const debit = Decimal.min(request, Decimal.max(0, toDecimal(org.balance)))
  if (debit.isZero()) return '0'
  let unallocated = debit
  const operationId = generateId()
  while (unallocated.gt(0)) {
    const grants = await tx
      .select()
      .from(emailCreditGrant)
      .where(
        and(
          eq(emailCreditGrant.organizationId, organizationId),
          eq(emailCreditGrant.status, 'claimed'),
          gt(emailCreditGrant.remaining, '0')
        )
      )
      .orderBy(asc(emailCreditGrant.claimedAt), asc(emailCreditGrant.id))
      .limit(100)
      .for('update')
    if (!grants.length) break
    for (const grant of grants) {
      const consumed = Decimal.min(unallocated, toDecimal(grant.remaining))
      await tx
        .update(emailCreditGrant)
        .set({
          remaining: toDecimal(grant.remaining).minus(consumed).toString(),
          spent: toDecimal(grant.spent).plus(consumed).toString(),
          updatedAt: new Date(),
        })
        .where(eq(emailCreditGrant.id, grant.id))
      await tx.insert(usageCreditEntry).values({
        id: generateId(),
        grantId: grant.id,
        operationId,
        kind: 'consumed',
        amount: consumed.toString(),
        actor: { kind: 'billing', source },
      })
      unallocated = unallocated.minus(consumed)
      if (unallocated.isZero()) break
    }
  }
  await tx
    .update(organization)
    .set({ creditBalance: sql`${organization.creditBalance} - ${debit.toString()}::numeric` })
    .where(eq(organization.id, organizationId))
  return debit.toString()
}
