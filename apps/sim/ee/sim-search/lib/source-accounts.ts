import { db } from '@sim/db'
import { credential, credentialGroup, credentialGroupEnrollment, mcpServers } from '@sim/db/schema'
import { and, asc, eq, inArray, isNull, not, or, type SQL, sql } from 'drizzle-orm'
import type { DbOrTx, DbTransaction } from '@/lib/db/types'
import {
  liveSearchMcpConnector,
  liveSearchSavedMemberProvider,
} from '@/lib/knowledge/live/source-catalog'
import {
  LIVE_SEARCH_PROVIDER_CATALOG,
  type LiveSearchProviderId,
} from '@/lib/knowledge/search/live-provider-catalog'
import { holdsItemEverywhere } from '@/lib/permission-groups/access-grants.server'
import { accessItemKey } from '@/lib/permission-groups/access-items'

/** Everyone who connected the source, or only those no grant gives it to. */
export type SourceAccountOwners = 'everyone' | 'without_grant'

/**
 * The accounts members connected to the organization for one source, including ones waiting to be
 * reconnected. A saved credential counts only where its provider always stands for one person: for
 * any other provider it may be a connection the whole organization shares.
 */
function connectedAccounts(organizationId: string, source: LiveSearchProviderId): SQL | undefined {
  const mcpConnector = liveSearchMcpConnector(source)
  const savedProvider = liveSearchSavedMemberProvider(source)
  const connected = inArray(credential.managedOauthStatus, ['active', 'needs_reauth'])
  return and(
    eq(credential.organizationId, organizationId),
    isNull(credential.revokedAt),
    or(
      and(
        eq(credential.type, 'managed_oauth'),
        inArray(credential.providerId, [
          ...LIVE_SEARCH_PROVIDER_CATALOG[source].credentialProviderIds,
        ]),
        connected
      ),
      mcpConnector
        ? and(
            eq(credential.type, 'managed_mcp'),
            eq(mcpServers.managedConnectorId, mcpConnector),
            connected
          )
        : undefined,
      savedProvider
        ? and(eq(credential.type, 'service_account'), eq(credential.providerId, savedProvider))
        : undefined
    )
  )
}

/** One person per enrollment; a saved credential has none and belongs to whoever saved it. */
const accountPerson = sql<string>`coalesce(${credential.credentialGroupEnrollmentId}, ${credential.createdBy})`

/** Who that person is in Sim; null while an enrollment is not bound to anyone. */
const accountUserId = sql`case when ${credential.credentialGroupEnrollmentId} is null then ${credential.createdBy} else ${credentialGroupEnrollment.userId} end`

function ownedBy(
  executor: DbOrTx,
  organizationId: string,
  source: LiveSearchProviderId,
  owners: SourceAccountOwners
): SQL | undefined {
  if (owners === 'everyone') return undefined
  const item = accessItemKey({ kind: 'search_source', id: source })
  return not(holdsItemEverywhere(executor, organizationId, item, accountUserId))
}

/** How many people have an account connected for a source. */
export async function countSourceAccountPeople(
  organizationId: string,
  source: LiveSearchProviderId,
  owners: SourceAccountOwners
): Promise<number> {
  const [row] = await db
    .select({ people: sql<number>`count(distinct ${accountPerson})`.mapWith(Number) })
    .from(credential)
    .leftJoin(mcpServers, eq(mcpServers.id, credential.mcpServerId))
    .leftJoin(
      credentialGroupEnrollment,
      eq(credentialGroupEnrollment.id, credential.credentialGroupEnrollmentId)
    )
    .where(
      and(connectedAccounts(organizationId, source), ownedBy(db, organizationId, source, owners))
    )
  return row.people
}

export interface DisconnectedSourceAccounts {
  people: number
  /** Accounts revoked and kept, which their owners can reconnect. */
  revokedIds: string[]
  /** Saved credentials deleted. */
  deletedIds: string[]
  /** Accounts whose pooled MCP connections the caller closes once the transaction commits. */
  mcpCredentialIds: string[]
}

/**
 * Disconnects the accounts `owners` connected for a source, as each owner's own Disconnect would: a saved
 * credential is deleted and any other is revoked. People may connect again afterwards, so their
 * open invitation links are left alone. The account group is locked before its accounts, as
 * connecting one does, so an account being connected right now is included.
 */
export async function disconnectSourceAccounts(
  tx: DbTransaction,
  organizationId: string,
  source: LiveSearchProviderId,
  owners: SourceAccountOwners
): Promise<DisconnectedSourceAccounts> {
  await tx
    .select({ id: credentialGroup.id })
    .from(credentialGroup)
    .where(eq(credentialGroup.organizationId, organizationId))
    .orderBy(asc(credentialGroup.id))
    .for('update')
  const accounts = await tx
    .select({ id: credential.id, type: credential.type, person: accountPerson })
    .from(credential)
    .leftJoin(mcpServers, eq(mcpServers.id, credential.mcpServerId))
    .leftJoin(
      credentialGroupEnrollment,
      eq(credentialGroupEnrollment.id, credential.credentialGroupEnrollmentId)
    )
    .where(
      and(connectedAccounts(organizationId, source), ownedBy(tx, organizationId, source, owners))
    )
    .orderBy(asc(credential.id))
    .for('update', { of: credential })
  const saved = accounts.filter((row) => row.type === 'service_account').map((row) => row.id)
  const managed = accounts.filter((row) => row.type !== 'service_account').map((row) => row.id)
  if (managed.length) {
    const now = new Date()
    await tx
      .update(credential)
      .set({ managedOauthStatus: 'revoked', revokedAt: now, updatedAt: now })
      .where(inArray(credential.id, managed))
  }
  if (saved.length) await tx.delete(credential).where(inArray(credential.id, saved))
  return {
    people: new Set(accounts.map((row) => row.person)).size,
    revokedIds: managed,
    deletedIds: saved,
    mcpCredentialIds: accounts.filter((row) => row.type === 'managed_mcp').map((row) => row.id),
  }
}
