import { db } from '@sim/db'
import { organization } from '@sim/db/schema'
import { eq } from 'drizzle-orm'
import { settleOrganizationCreditPeriod } from '@/lib/billing/accounting/period-settlement'
import {
  getSponsoredAllowanceContext,
  sponsoredUsageHeadroom,
} from '@/lib/billing/sponsorships/allowance'

/** Settles current sponsored costs before computing spendable headroom. Never authorizes access. */
export async function readSponsoredUsageStatus(organizationId: string, at = new Date()) {
  return db.transaction(async (tx) => {
    const context = await getSponsoredAllowanceContext(organizationId, at, tx)
    if (!context) throw new Error('Original sponsorship accounting is unavailable')
    const settled = await settleOrganizationCreditPeriod(tx, context)
    const [org] = await tx.select().from(organization).where(eq(organization.id, organizationId))
    if (!org) throw new Error('Original sponsorship payer is unavailable')
    return {
      ...sponsoredUsageHeadroom({
        usageAfterRefresh: settled.usageAfterRefresh,
        includedUsageDollars: context.includedUsageDollars,
        creditsApplied: settled.creditsApplied,
        absorbedOverage: settled.absorbedOverage,
        creditBalance: org.creditBalance,
        configuredUsageLimit: org.orgUsageLimit ?? '0',
      }),
      period: context.period,
    }
  })
}
