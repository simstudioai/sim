import { db } from '@sim/db'
import { WORKSPACE_MEMBERSHIP_REQUEST_EXPIRED_REASON } from '@/ee/access-requests/lib/constants'
import { closeExpiredAccessRequestsTx } from '@/ee/access-requests/lib/filing'

const EXPIRY_BATCH_SIZE = 200
const EXPIRY_TIME_BUDGET_MS = 60_000

/**
 * Closes pending requests past their expiry, a batch per transaction, until none are left or the
 * time budget runs out; the next run continues. A request a reviewer holds is skipped for now.
 */
export async function expirePendingAccessRequests(): Promise<{ closed: number }> {
  const stopAt = Date.now() + EXPIRY_TIME_BUDGET_MS
  let closed = 0
  while (Date.now() < stopAt) {
    const batch = await db.transaction((tx) =>
      closeExpiredAccessRequestsTx(
        tx,
        WORKSPACE_MEMBERSHIP_REQUEST_EXPIRED_REASON,
        EXPIRY_BATCH_SIZE
      )
    )
    closed += batch
    if (batch < EXPIRY_BATCH_SIZE) break
  }
  return { closed }
}
