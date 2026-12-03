import { dbFor } from '@sim/db'
import {
  credentialGroupConnectionRequest,
  credentialGroupEnrollment,
  credentialGroupEnrollmentLink,
} from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { and, asc, eq, inArray, lt, sql } from 'drizzle-orm'
import { DAY_MS } from '@/lib/credential-groups/limits'

const logger = createLogger('CleanupCredentialGroupLinks')
const cleanupDb = dbFor('cleanup')

/** The daily cap reads one day of the request log; a second day is slack for clock skew. */
const CONNECTION_REQUEST_RETENTION_MS = 2 * DAY_MS
/** Session links expire after an hour; a day past that they only explain an old link. */
const EXPIRED_SESSION_LINK_RETENTION_MS = DAY_MS
const CREDENTIAL_GROUP_PRUNE_BATCH_SIZE = 1_000
/** Batches per table per run; a larger backlog drains over the next runs. */
const MAX_BATCHES_PER_TABLE = 5

/** Runs a bounded batch delete until one comes up short or the batch cap is reached. */
async function drain(deleteBatch: () => Promise<number>): Promise<number> {
  let deleted = 0
  for (let batch = 0; batch < MAX_BATCHES_PER_TABLE; batch += 1) {
    const count = await deleteBatch()
    deleted += count
    if (count < CREDENTIAL_GROUP_PRUNE_BATCH_SIZE) break
  }
  return deleted
}

/**
 * Deletes workflow connection request log rows older than two days, and `self` and `connect`
 * links that expired more than a day ago. Emailed links are kept: once bound, they outlive their
 * expiry. A session link whose hash an enrollment's legacy invitation column still names is kept
 * too, since deleting its row would let that token resolve through the column instead. Each
 * batch takes its rows oldest first, skipping rows another run has locked.
 */
export async function runCleanupCredentialGroupLinks(
  now = new Date()
): Promise<{ connectionRequests: number; sessionLinks: number }> {
  const requestCutoff = new Date(now.getTime() - CONNECTION_REQUEST_RETENTION_MS)
  const linkCutoff = new Date(now.getTime() - EXPIRED_SESSION_LINK_RETENTION_MS)
  const request = credentialGroupConnectionRequest
  const link = credentialGroupEnrollmentLink

  const connectionRequests = await drain(async () => {
    const removed = await cleanupDb
      .delete(request)
      .where(
        inArray(
          request.id,
          cleanupDb
            .select({ id: request.id })
            .from(request)
            .where(lt(request.createdAt, requestCutoff))
            .orderBy(asc(request.createdAt))
            .limit(CREDENTIAL_GROUP_PRUNE_BATCH_SIZE)
            .for('update', { skipLocked: true })
        )
      )
      .returning({ id: request.id })
    return removed.length
  })

  const sessionLinks = await drain(async () => {
    const removed = await cleanupDb
      .delete(link)
      .where(
        inArray(
          link.id,
          cleanupDb
            .select({ id: link.id })
            .from(link)
            .where(
              and(
                inArray(link.purpose, ['self', 'connect']),
                lt(link.expiresAt, linkCutoff),
                sql`not exists (select 1 from ${credentialGroupEnrollment} where ${and(
                  eq(credentialGroupEnrollment.id, link.enrollmentId),
                  eq(credentialGroupEnrollment.invitationTokenHash, link.tokenHash)
                )})`
              )
            )
            .orderBy(asc(link.expiresAt))
            .limit(CREDENTIAL_GROUP_PRUNE_BATCH_SIZE)
            .for('update', { skipLocked: true })
        )
      )
      .returning({ id: link.id })
    return removed.length
  })

  if (connectionRequests > 0 || sessionLinks > 0)
    logger.info('Pruned credential group connect history', { connectionRequests, sessionLinks })
  return { connectionRequests, sessionLinks }
}
