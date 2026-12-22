import { db } from '@sim/db'
import { assistantSourceItem } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { and, eq, inArray, sql } from 'drizzle-orm'
import { withResourceOutboundScope } from '@/lib/core/network/resource-scope.server'
import { subjectTokenTenant } from '@/lib/knowledge/access/tokens'
import { type DocumentLink, parseDocumentLinks } from '@/lib/knowledge/live/links'
import {
  accountStanding,
  lockFoundAccount,
  reachedAccounts,
  type SourceAccountRow,
} from '@/lib/mothership/sources/accounts'
import { isSourcesEnabled } from '@/lib/mothership/sources/availability'
import { SourceDeliveryError } from '@/lib/mothership/sources/delivery'
import { saveDocument, SourcePausedError } from '@/lib/mothership/sources/item-refresh'
import {
  claimItem,
  expediteItem,
  findActiveItem,
  finishItems,
  isSeenBy,
  loadObservers,
  makeItemReadAgain,
  recordNodes,
} from '@/lib/mothership/sources/items'
import { SOURCE_PROVIDERS, sourceProvider } from '@/lib/mothership/sources/providers'
import { linearWorkspaceOf } from '@/lib/mothership/sources/providers/linear'
import { openSourceSession } from '@/lib/mothership/sources/session'
import { seePlace, witnessOf } from '@/lib/mothership/sources/sightings'
import {
  type DocumentSource,
  GLOBAL_TENANT,
  inheritsAccess,
  keepsDocuments,
  SourceCallError,
  type SourceDocument,
  type SourceProvider,
  type SourceRef,
} from '@/lib/mothership/sources/types'

const logger = createLogger('AssistantSourceRefresh')

export type SourceRefreshStatus = 'refreshed' | 'unchanged' | 'not_available'

interface Named extends SourceRef {
  provider: SourceProvider
  tenant?: string
  /** The workspace a link named, where an id repeats across them, as a Linear issue's key does. */
  workspace?: string
  /** Other kinds it may be kept as, where one address names either, as a GitHub number does. */
  otherTypes?: readonly string[]
}

/** A document that can be refreshed: one of a source that keeps documents. */
interface Target extends Named {
  provider: DocumentSource
}

/**
 * The documents a pasted link may name. A Linear link has an issue's key, which Linear takes too,
 * and its workspace, which the issue read is checked against.
 */
function linkTargets(link: DocumentLink): Named[] {
  if ('blob' in link) return []
  switch (link.provider) {
    case 'linear':
      return [
        {
          provider: SOURCE_PROVIDERS.linear,
          tenant: GLOBAL_TENANT,
          type: 'issue',
          externalId: link.issueKey,
          workspace: link.workspace,
        },
      ]
    case 'jira':
      return [
        {
          provider: SOURCE_PROVIDERS.jira,
          tenant: link.host,
          type: 'issue',
          externalId: link.reference.id,
        },
      ]
    case 'confluence':
      return link.reference.kind === 'page'
        ? [
            {
              provider: SOURCE_PROVIDERS.confluence,
              tenant: link.host,
              type: 'page',
              externalId: link.reference.id,
            },
          ]
        : []
    case 'google_drive':
      return [
        {
          provider: SOURCE_PROVIDERS['google-drive'],
          tenant: GLOBAL_TENANT,
          type: 'file',
          externalId: link.reference.id,
        },
      ]
    /**
     * GitHub numbers issues and pull requests together and reads either by its number, so a link
     * names whichever of the two the crawler keeps.
     */
    case 'github':
      return link.reference.kind === 'issues'
        ? [
            {
              provider: SOURCE_PROVIDERS.github,
              tenant: GLOBAL_TENANT,
              type: 'issue',
              otherTypes: ['pull-request'],
              externalId: `${link.reference.container}#${link.reference.id}`,
            },
          ]
        : []
    default:
      return []
  }
}

/** A document named as `<provider>:<type>:<external id>`, or by its address at the provider. */
function parseTargets(ref: string): Target[] {
  const links = parseDocumentLinks(ref)
  const [key, type, ...rest] = ref.split(':')
  const provider = sourceProvider(key)
  const named: Named[] = links
    ? links.flatMap(linkTargets)
    : provider && rest.length
      ? [{ provider, type, externalId: rest.join(':') }]
      : []
  /** A source that keeps only places has nothing to refresh: its items are read when asked. */
  return named.flatMap((target) => {
    const { provider: source } = target
    return keepsDocuments(source) && target.externalId && source.documents.includes(target.type)
      ? [{ ...target, provider: source }]
      : []
  })
}

/** The tenants a document could be in: the one named, else those where one by that id is known. */
async function tenantsOf(target: Target, account: SourceAccountRow): Promise<string[]> {
  if (target.tenant) return [target.tenant]
  const known = await db
    .selectDistinct({ tenant: assistantSourceItem.tenant })
    .from(assistantSourceItem)
    .where(
      and(
        eq(assistantSourceItem.organizationId, account.organizationId),
        eq(assistantSourceItem.provider, target.provider.key),
        eq(assistantSourceItem.externalId, target.externalId),
        inArray(assistantSourceItem.type, [target.type, ...(target.otherTypes ?? [])])
      )
    )
  const tenants = known.map((row) => row.tenant)
  return [...new Set([...tenants, subjectTokenTenant(account.accountToken), GLOBAL_TENANT])]
}

/**
 * Reads one document now, with the account of the person asking, and saves it as the crawler would.
 * Someone who cannot open it, and someone asking for what does not exist, get the same answer, and
 * neither leaves a trace.
 */
export async function refreshDocumentFor(
  person: { userId: string; organizationId: string },
  ref: string,
  signal?: AbortSignal
): Promise<SourceRefreshStatus> {
  const { organizationId, userId } = person
  const targets = parseTargets(ref.trim())
  if (!targets.length || !(await isSourcesEnabled(organizationId))) return 'not_available'
  /**
   * Read as the person asking: through a connection of their own to each account the crawler is
   * bound to, whoever's connection the crawler uses for it.
   */
  const accounts = (await reachedAccounts(userId, organizationId)).map(
    ({ account, credentialId }) => ({ ...account, userId, credentialId })
  )
  return withResourceOutboundScope({ organizationId }, async () => {
    for (const target of targets)
      for (const account of accounts) {
        if (account.provider !== target.provider.key) continue
        if ((await accountStanding(account)) !== 'ready') continue
        const observedAt = new Date().toISOString()
        const read = await readAs(account, target, signal)
        if (!read) continue
        if (!read.document) {
          await recheck(account, target, read.unkept)
          continue
        }
        /** The same key in another of the person's workspaces is another issue. */
        if (target.workspace && linearWorkspaceOf(read.document.url) !== target.workspace) continue
        const saved = await save(account, target.provider, read.document, observedAt, signal)
        if (saved) return saved
      }
    return 'not_available'
  })
}

/**
 * The document as the account reads it, or the tenants where it is gone for the account or nothing
 * of it may be kept, whose kept copy is looked at again. Null when the account could not be used.
 */
async function readAs(
  account: SourceAccountRow,
  target: Target,
  signal?: AbortSignal
): Promise<{ document?: SourceDocument; unkept: string[] } | null> {
  const { userId, credentialId, organizationId, accountToken } = account
  if (!userId || !credentialId) return null
  try {
    const session = await openSourceSession(
      target.provider,
      { userId, credentialId, organizationId, accountToken },
      signal
    )
    const unkept: string[] = []
    for (const tenant of await tenantsOf(target, account)) {
      const document = await target.provider
        .read(session, {
          type: target.type,
          externalId: target.externalId,
          tenant,
        })
        .catch((error: unknown) => {
          if (error instanceof SourceCallError && error.kind === 'gone') return undefined
          throw error
        })
      if (document) return { document, unkept }
      unkept.push(tenant)
    }
    return { unkept }
  } catch (error) {
    if (!(error instanceof SourceCallError)) throw error
    logger.info('A document could not be refreshed', { kind: error.kind })
    return null
  }
}

/**
 * Has the crawler look again, soon, at a copy it keeps of what an account could not open or may not
 * keep now, such as a deleted issue or a Jira issue just given a security level, so that it goes.
 * Only one the account was seen to reach is looked at, so a person asking about what they never
 * could see leaves nothing behind.
 */
async function recheck(account: SourceAccountRow, target: Target, tenants: string[]) {
  for (const tenant of tenants) {
    const scope = {
      organizationId: account.organizationId,
      provider: target.provider.key,
      tenant,
    }
    for (const type of [target.type, ...(target.otherTypes ?? [])]) {
      const row =
        (await findActiveItem(scope, { type, externalId: target.externalId })) ??
        (target.workspace
          ? await findLinearIssue(scope, type, target.externalId, target.workspace)
          : undefined)
      if (row?.deliveredParts && (await isSeenBy(target.provider, account.id, row)))
        await makeItemReadAgain(row.id)
    }
  }
}

/**
 * The Linear issue a link names by its key in its workspace, as issues are kept by their permanent
 * id. It is looked for under the teams whose key the issue key starts with.
 */
async function findLinearIssue(
  scope: { organizationId: string; provider: string; tenant: string },
  type: string,
  key: string,
  workspace: string
) {
  const team = key.slice(0, key.lastIndexOf('-'))
  if (!team) return undefined
  const inScope = and(
    eq(assistantSourceItem.organizationId, scope.organizationId),
    eq(assistantSourceItem.provider, scope.provider),
    eq(assistantSourceItem.tenant, scope.tenant),
    eq(assistantSourceItem.status, 'active')
  )
  const teams = db
    .select({ externalId: assistantSourceItem.externalId })
    .from(assistantSourceItem)
    .where(
      and(
        inScope,
        sql`NOT ${assistantSourceItem.isDocument}`,
        sql`${assistantSourceItem.meta} ->> 'key' = ${team}`
      )
    )
  const [row] = await db
    .select()
    .from(assistantSourceItem)
    .where(
      and(
        inScope,
        inArray(assistantSourceItem.parentExternalId, teams),
        eq(assistantSourceItem.type, type),
        sql`${assistantSourceItem.meta} ->> 'key' = ${key}`,
        sql`${assistantSourceItem.meta} ->> 'workspace' = ${workspace}`
      )
    )
    .limit(1)
  return row
}

/** Null when the document is not in a place a listing found. */
async function save(
  account: SourceAccountRow,
  provider: SourceProvider,
  document: SourceDocument,
  observedAt: string,
  signal?: AbortSignal
): Promise<SourceRefreshStatus | null> {
  const { organizationId } = account
  const { node } = document
  const scope = { organizationId, provider: provider.key, tenant: node.tenant }
  const place =
    inheritsAccess(provider) && node.parent && (await findActiveItem(scope, node.parent))
  if (inheritsAccess(provider) && !place) return null
  const itemId = await db.transaction(async (tx) => {
    /** An account opted out or withdrawn as the document was read takes nothing from the read. */
    const current = await lockFoundAccount(tx, account)
    if (!current) return undefined
    const { ids } = await recordNodes(
      tx,
      { organizationId, provider, account: witnessOf(current) },
      [node]
    )
    if (place) await seePlace(tx, provider, current, place.id)
    return ids[0]
  })
  if (!itemId) return null
  const row = await claimItem(itemId)
  /** A worker has it and is reading it now, or is about to. */
  if (!row) {
    await expediteItem(db, itemId)
    return 'refreshed'
  }
  try {
    const observers = (await loadObservers(provider, [row])).get(itemId) ?? []
    const saved = await saveDocument(provider, row, document, observers, observedAt, signal)
    /** Something newer was already there, so the crawler reads it again rather than take this. */
    if (saved?.outcomes.includes('stale')) {
      await finishItems([row], new Date())
      return 'unchanged'
    }
    /** Nothing of it may be kept now, so the crawler, which takes the copy away, reads it next. */
    await finishItems(
      [row],
      saved ? saved.next : row.deliveredParts ? new Date() : row.refreshAt,
      saved?.changes
    )
    if (!saved || saved.outcomes.includes('refused')) return 'not_available'
    return saved.outcomes.includes('applied') ? 'refreshed' : 'unchanged'
  } catch (error) {
    /** The crawler takes it up from here. */
    await finishItems([row], new Date())
    if (error instanceof SourceDeliveryError || error instanceof SourcePausedError)
      return 'not_available'
    throw error
  }
}
