import { db } from '@sim/db'
import { account, credential, knowledgeConnector } from '@sim/db/schema'
import { and, eq, inArray, isNull, type SQL, sql } from 'drizzle-orm'
import type { DbOrTx } from '@/lib/db/types'
import { CONTENT_ENGINE_ACCESS_MODES } from '@/lib/knowledge/connectors/access-modes'
import {
  CREDENTIAL_REMOVED_SYNC_ERROR,
  CREDENTIAL_REVOKED_SYNC_ERROR,
} from '@/lib/knowledge/connectors/sync-limits'
import { buildSyncUnscheduledUpdate } from '@/lib/knowledge/connectors/sync-lock'
import { extractSlackTeamId, installationFilter, isSlackProvider } from '@/lib/oauth/slack'

/**
 * Puts the connectors a reconnected account had unscheduled back on their schedule.
 *
 * A sync that finds its credential rejected by the source leaves the connector unscheduled
 * with {@link CREDENTIAL_REVOKED_SYNC_ERROR}, since retrying cannot help until someone
 * authorizes again. Reauthorizing the account is that moment: every connector on a credential
 * of that account still carrying the error is due now, with its failure count cleared. A Slack
 * reauthorization repairs the installation's shared token chain, so the connectors on every
 * credential of the installation's sibling accounts are due as well. Connectors paused or
 * disabled for another reason keep their state, and a connector that already moved on is left
 * alone.
 */
export async function resumeConnectorsAfterCredentialReconnect(
  accountId: string,
  now: Date
): Promise<void> {
  const [reconnected] = await db
    .select({ providerId: account.providerId, providerAccountId: account.accountId })
    .from(account)
    .where(eq(account.id, accountId))
    .limit(1)
  if (!reconnected) return
  const slackTeamId = isSlackProvider(reconnected.providerId)
    ? extractSlackTeamId(reconnected.providerAccountId)
    : null
  const repairedAccounts = slackTeamId
    ? inArray(
        credential.accountId,
        db.select({ id: account.id }).from(account).where(installationFilter(slackTeamId))
      )
    : eq(credential.accountId, accountId)
  await db
    .update(knowledgeConnector)
    .set({
      status: 'active',
      lastSyncError: null,
      consecutiveFailures: 0,
      nextSyncAt: now,
      updatedAt: now,
    })
    .where(
      and(
        inArray(
          knowledgeConnector.credentialId,
          db.select({ id: credential.id }).from(credential).where(repairedAccounts)
        ),
        eq(knowledgeConnector.status, 'error'),
        eq(knowledgeConnector.lastSyncError, CREDENTIAL_REVOKED_SYNC_ERROR)
      )
    )
}

/**
 * Takes the credential away from the connectors `matching` selects. A content-engine connector
 * with no API key of its own cannot sync without it, so it leaves the due sweep with the reconnect
 * error; paused and disabled connectors keep their status. A connector that still holds an API key,
 * or a members-mode connector that only loses its optional dedicated content credential, keeps
 * running and merely drops the reference.
 */
export async function removeConnectorCredential(
  executor: DbOrTx,
  matching: SQL,
  now: Date
): Promise<void> {
  await executor
    .update(knowledgeConnector)
    .set({
      ...buildSyncUnscheduledUpdate(now, CREDENTIAL_REMOVED_SYNC_ERROR),
      credentialId: null,
      status: sql`CASE WHEN ${knowledgeConnector.status} IN ('paused', 'disabled') THEN ${knowledgeConnector.status} ELSE 'error' END`,
    })
    .where(
      and(
        matching,
        inArray(knowledgeConnector.accessMode, [...CONTENT_ENGINE_ACCESS_MODES]),
        isNull(knowledgeConnector.encryptedApiKey)
      )
    )
  await executor
    .update(knowledgeConnector)
    .set({ credentialId: null, updatedAt: now })
    .where(matching)
}
