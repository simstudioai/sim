import { dbFor } from '@sim/db'
import {
  credentialGroupConnectionRequest,
  credentialGroupEnrollment,
  credentialGroupEnrollmentLink,
} from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { and, asc, eq, inArray, lte, not } from 'drizzle-orm'
import { DAY_MS } from '@/lib/credential-groups/limits'
import { unexpiredLinkCondition } from '@/lib/credential-groups/links'

const logger = createLogger('CleanupCredentialGroupLinks')
const cleanupDb = dbFor('cleanup')

/** The daily cap reads one day of the request log; a second day is slack for clock skew. */
const CONNECTION_REQUEST_RETENTION_MS = 2 * DAY_MS
/** Session links expire after an hour; a day past that they only explain an old link. */
const EXPIRED_SESSION_LINK_RETENTION_MS = DAY_MS
const CREDENTIAL_GROUP_PRUNE_BATCH_SIZE = 1_000
/** Batches per table per run; a larger backlog drains over the next runs. */
const MAX_BATCHES_PER_TABLE = 5

interface DrainResult {
  deleted: number
  failed: boolean
}

/**
 * Runs a bounded batch delete until one comes up short or the batch cap is reached. A failure is
 * logged and ends only this drain, so one table's trouble never stops the other's retention.
 */
async function drain(table: string, deleteBatch: () => Promise<number>): Promise<DrainResult> {
  let deleted = 0
  try {
    for (let batch = 0; batch < MAX_BATCHES_PER_TABLE; batch += 1) {
      const count = await deleteBatch()
      deleted += count
      if (count < CREDENTIAL_GROUP_PRUNE_BATCH_SIZE) break
    }
    return { deleted, failed: false }
  } catch (error) {
    logger.error('Credential group retention drain failed', {
      table,
      deleted,
      error: getErrorMessage(error),
    })
    return { deleted, failed: true }
  }
}

/**
 * Deletes workflow connection request log rows two or more days old, and `self` and `connect`
 * links that expired a day or more ago. A row exactly at either cutoff is deleted, matching how
 * {@link unexpiredLinkCondition} treats a link at its expiry. Emailed links are kept: once bound,
 * they outlive their expiry. Each batch takes its rows oldest first, skipping rows another run has
 * locked. `failedTables` names each table whose drain failed after the other still ran.
 */
export async function runCleanupCredentialGroupLinks(
  now = new Date()
): Promise<{ connectionRequests: number; sessionLinks: number; failedTables: string[] }> {
  const requestCutoff = new Date(now.getTime() - CONNECTION_REQUEST_RETENTION_MS)
  const linkCutoff = new Date(now.getTime() - EXPIRED_SESSION_LINK_RETENTION_MS)
  const request = credentialGroupConnectionRequest
  const link = credentialGroupEnrollmentLink

  const connectionRequestDrain = await drain('connection_requests', async () => {
    const removed = await cleanupDb
      .delete(request)
      .where(
        inArray(
          request.id,
          cleanupDb
            .select({ id: request.id })
            .from(request)
            .where(lte(request.createdAt, requestCutoff))
            .orderBy(asc(request.createdAt))
            .limit(CREDENTIAL_GROUP_PRUNE_BATCH_SIZE)
            .for('update', { skipLocked: true })
        )
      )
      .returning({ id: request.id })
    return removed.length
  })

  const sessionLinkDrain = await drain('session_links', async () => {
    const removed = await cleanupDb
      .delete(link)
      .where(
        inArray(
          link.id,
          cleanupDb
            .select({ id: link.id })
            .from(link)
            .innerJoin(
              credentialGroupEnrollment,
              eq(credentialGroupEnrollment.id, link.enrollmentId)
            )
            .where(
              and(
                inArray(link.purpose, ['self', 'connect']),
                not(unexpiredLinkCondition(linkCutoff))
              )
            )
            .orderBy(asc(link.expiresAt))
            .limit(CREDENTIAL_GROUP_PRUNE_BATCH_SIZE)
            .for('update', { of: link, skipLocked: true })
        )
      )
      .returning({ id: link.id })
    return removed.length
  })

  const connectionRequests = connectionRequestDrain.deleted
  const sessionLinks = sessionLinkDrain.deleted
  const failedTables = [
    ...(connectionRequestDrain.failed ? ['connection_requests'] : []),
    ...(sessionLinkDrain.failed ? ['session_links'] : []),
  ]
  if (connectionRequests > 0 || sessionLinks > 0)
    logger.info('Pruned credential group connect history', { connectionRequests, sessionLinks })
  return { connectionRequests, sessionLinks, failedTables }
}
