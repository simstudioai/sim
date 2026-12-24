import { db } from '@sim/db'
import { assistantSourceAccount } from '@sim/db/schema'
import { and, eq } from 'drizzle-orm'
import { LRUCache } from 'lru-cache'
import { subjectTokenTenant } from '@/lib/knowledge/access/tokens'
import {
  credentialToken,
  lockFoundAccount,
  type SourceAccountRow,
} from '@/lib/mothership/sources/accounts'
import { canHaveSources, isSourcesEnabled } from '@/lib/mothership/sources/availability'
import { expediteItem, findActiveItem, recordNodes } from '@/lib/mothership/sources/items'
import { SOURCE_PROVIDERS } from '@/lib/mothership/sources/providers'
import { SOURCE_READ_TOOLS } from '@/lib/mothership/sources/read-tools'
import { openSourceSession } from '@/lib/mothership/sources/session'
import { witnessOf } from '@/lib/mothership/sources/sightings'
import { inheritsAccess, keepsDocuments, type SourceProvider } from '@/lib/mothership/sources/types'

/** A connection the crawler isn't bound to is remembered briefly, so its reads cost no query. */
const notBound = new LRUCache<string, true>({ max: 50_000, ttl: 60_000 })

/** Whether a connection reaches a tenant a read named, by connection, account and tenant. */
const reaches = new LRUCache<string, boolean>({ max: 50_000, ttl: 60_000 })

async function ownsTenant(
  provider: SourceProvider,
  account: SourceAccountRow,
  tenant: string
): Promise<boolean> {
  const { userId, credentialId } = account
  if (!provider.ownsTenant) return true
  if (!userId || !credentialId) return false
  /** A connection keeps its id when reconnected as another account, so the account is keyed too. */
  const key = `${credentialId}:${account.accountToken}:${tenant}`
  const known = reaches.get(key)
  if (known !== undefined) return known
  const session = await openSourceSession(provider, { ...account, userId, credentialId })
  const owned = await provider.ownsTenant(session, tenant)
  reaches.set(key, owned)
  return owned
}

interface SourceRead {
  toolId: string
  credentialId: string
  params: Record<string, unknown>
  output: Record<string, unknown>
}

async function findAccount(credentialId: string): Promise<SourceAccountRow | undefined> {
  if (notBound.get(credentialId)) return undefined
  const [account] = await db
    .select()
    .from(assistantSourceAccount)
    .where(
      and(
        eq(assistantSourceAccount.credentialId, credentialId),
        eq(assistantSourceAccount.status, 'active')
      )
    )
  if (!account) notBound.set(credentialId, true)
  return account
}

/**
 * Takes what someone's own tool call says about a source: that their account can see the item, and
 * whether it changed, in which case it is read again soon, by the crawler and by its rules. Only
 * which item it was is taken from the result, since a tool's result can be partial. Does nothing
 * for an account the crawler is not bound to.
 */
export async function recordSourceRead({
  toolId,
  credentialId,
  params,
  output,
}: SourceRead): Promise<void> {
  const provider = SOURCE_PROVIDERS[SOURCE_READ_TOOLS[toolId]]
  /** A source that keeps only places takes nothing from a read, which is answered live. */
  if (!canHaveSources() || !provider || !keepsDocuments(provider)) return
  const read = provider.reads[toolId]?.(params, output)
  if (!read) return
  const account = await findAccount(credentialId)
  if (account?.provider !== provider.key || !(await isSourcesEnabled(account.organizationId)))
    return
  const { organizationId, accountToken } = account
  /** A connection reconnected as another provider account says nothing of this one. */
  if ((await credentialToken(credentialId)) !== accountToken) return
  /** A read that names its tenant counts only where the account itself reaches that tenant. */
  if (read.tenant && !(await ownsTenant(provider, account, read.tenant))) return
  const scope = {
    organizationId,
    provider: provider.key,
    tenant: read.tenant || subjectTokenTenant(accountToken),
  }
  /**
   * A read is no proof of seeing its place: a private team can share one issue with someone outside
   * it. Only a listing shows who sees a place, so a read records the document and nothing more.
   */
  if (inheritsAccess(provider) && !(read.parent && (await findActiveItem(scope, read.parent))))
    return
  const known = await findActiveItem(scope, read)
  await db.transaction(async (tx) => {
    /** An account opted out or withdrawn since it was found takes nothing more from the read. */
    const current = await lockFoundAccount(tx, account)
    if (current?.credentialId !== credentialId) return
    const {
      ids: [itemId],
    } = await recordNodes(tx, { organizationId, provider, account: witnessOf(current) }, [
      {
        ...read,
        tenant: scope.tenant,
        name: read.name ?? known?.name ?? read.externalId,
        /** A tool's result can leave out what a listing keeps of the item. */
        meta: read.meta ?? known?.meta ?? undefined,
      },
    ])
    await expediteItem(tx, itemId)
  })
}
