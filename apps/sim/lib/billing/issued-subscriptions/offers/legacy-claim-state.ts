import { db } from '@sim/db'
import { copyOwnerClaimOffer, OwnerClaimPayloadError } from '@sim/db/legacy-owner-claim-offers'
import { issuedSubscriptionOffer, outboxEvent } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { and, eq } from 'drizzle-orm'
import { z } from 'zod'
import { ENTERPRISE_OWNER_CLAIM_EVENT_TYPE } from '@/lib/billing/enterprise-owner-claim-events'
import type { DbTransaction } from '@/lib/db/types'

/**
 * The Enterprise owner claims an offer can be copied from, as the release before offers left
 * them. That release keeps serving until its containers drain, so the claim stays authoritative
 * for what it did to the claim; these helpers read it where the offer path needs it.
 */

const logger = createLogger('LegacyOwnerClaimState')

const claimStateSchema = z.object({
  revokedAt: z.string().optional(),
  acceptance: z.object({}).passthrough().optional(),
})

/**
 * The owner claim an offer was copied from, locked so the previous release cannot revoke or accept
 * it meanwhile (its revoke locks the same row). Null when the offer was not copied from a claim,
 * or the claim is still open.
 */
export async function lockLegacyOwnerClaimState(
  tx: DbTransaction,
  offerId: string
): Promise<'revoked' | 'accepted' | null> {
  const [row] = await tx
    .select({ payload: outboxEvent.payload })
    .from(outboxEvent)
    .where(
      and(eq(outboxEvent.id, offerId), eq(outboxEvent.eventType, ENTERPRISE_OWNER_CLAIM_EVENT_TYPE))
    )
    .for('update')
    .limit(1)
  if (!row) return null
  const parsed = claimStateSchema.safeParse(row.payload)
  if (!parsed.success) throw new Error(`Enterprise owner claim ${offerId} has an invalid payload`)
  if (parsed.data.revokedAt) return 'revoked'
  if (parsed.data.acceptance) return 'accepted'
  return null
}

/**
 * Copies an owner claim the previous release created after the backfill's first pass, so its
 * emailed link works before the catch-up pass reaches it. A no-op when the offer row exists or no
 * claim has this id.
 */
export async function ensureLegacyOwnerClaimOffer(offerId: string): Promise<void> {
  const [existing] = await db
    .select({ id: issuedSubscriptionOffer.id })
    .from(issuedSubscriptionOffer)
    .where(eq(issuedSubscriptionOffer.id, offerId))
    .limit(1)
  if (existing) return
  try {
    if (await copyOwnerClaimOffer(db.$client, offerId)) {
      logger.info('Copied an owner claim the backfill had not reached', { offerId })
    }
  } catch (error) {
    if (!(error instanceof OwnerClaimPayloadError)) throw error
    logger.warn('Owner claim has an unreadable payload; left for the backfill to report', {
      offerId,
      error: error.message,
    })
  }
}
