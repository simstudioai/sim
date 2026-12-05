import { db } from '@sim/db'
import { emailCreditGrant, organization, usageCreditEntry } from '@sim/db/schema'
import { generateId } from '@sim/utils/id'
import { eq } from 'drizzle-orm'
import {
  executeTransactionallyIdempotent,
  IdempotencyPayloadMismatchError,
} from '@/lib/core/idempotency/transaction'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import type { DbTransaction } from '@/lib/db/types'

type GrantRecord = typeof emailCreditGrant.$inferSelect

/** Public grant value excludes issuer and claimant identity; receipts retain them privately. */
export function grantValue(row: GrantRecord) {
  return {
    id: row.id,
    recipientEmail: row.recipientEmail,
    amount: row.amount,
    remaining: row.remaining,
    spent: row.spent,
    removed: row.removed,
    status: row.status,
    revision: row.revision,
    reason: row.reason,
    claimedOrganizationId: row.claimedOrganizationId,
    claimedAt: row.claimedAt?.toISOString() ?? null,
    revokedAt: row.revokedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  }
}

/** Appends an immutable financial/administrative receipt inside the mutation transaction. */
export async function appendGrantEntry(
  tx: DbTransaction,
  entry: Omit<typeof usageCreditEntry.$inferInsert, 'id' | 'createdAt'>
) {
  await tx.insert(usageCreditEntry).values({ ...entry, id: generateId() })
}

class ClaimDestinationChanged extends Error {}

/** Org-before-grant lock order also covers a pending grant being claimed during revocation. */
export async function mutateGrant<T>(
  grantId: string,
  operationId: string,
  fingerprint: string,
  mutate: (tx: DbTransaction, grant: GrantRecord) => Promise<T>
): Promise<T> {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      return await db.transaction(async (tx) => {
        const [snapshot] = await tx
          .select({ organizationId: emailCreditGrant.organizationId })
          .from(emailCreditGrant)
          .where(eq(emailCreditGrant.id, grantId))
          .limit(1)
        if (!snapshot) throw new OrchestrationError('not_found', 'Grant not found')
        if (snapshot.organizationId) {
          await tx
            .select({ id: organization.id })
            .from(organization)
            .where(eq(organization.id, snapshot.organizationId))
            .for('update')
            .limit(1)
        }
        const [grant] = await tx
          .select()
          .from(emailCreditGrant)
          .where(eq(emailCreditGrant.id, grantId))
          .for('update')
          .limit(1)
        if (!grant) throw new OrchestrationError('not_found', 'Grant not found')
        if (grant.organizationId !== snapshot.organizationId) throw new ClaimDestinationChanged()
        const outcome = await executeTransactionallyIdempotent(tx, {
          namespace: 'email-credit-grant-mutation',
          operationId,
          requestFingerprint: fingerprint,
          operation: () => mutate(tx, grant),
        })
        return outcome.result
      })
    } catch (error) {
      if (error instanceof IdempotencyPayloadMismatchError)
        throw new OrchestrationError('conflict', error.message)
      if (!(error instanceof ClaimDestinationChanged)) throw error
    }
  }
  throw new OrchestrationError('conflict', 'Grant destination changed; retry the operation')
}

/** Serializes administrative edits; usage settlement does not change the editable offer revision. */
export function requireGrantRevision(grant: GrantRecord, expected: number) {
  if (grant.revision !== expected)
    throw new OrchestrationError('conflict', 'Grant changed; reload its current revision')
}
