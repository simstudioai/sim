import { db } from '@sim/db'
import {
  assistantSourceAccount,
  assistantSourceItem,
  assistantSourceObservation,
  type AssistantSourceProgress,
} from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { chunkArray } from '@sim/utils/helpers'
import { generateId } from '@sim/utils/id'
import { canonicalJson } from '@sim/utils/object'
import {
  compareStrings,
  sanitizeForJsonb,
  sanitizeValueForJsonb,
  truncateAtCodePoint,
} from '@sim/utils/string'
import {
  and,
  asc,
  eq,
  getTableColumns,
  gt,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  ne,
  notInArray,
  or,
  type SQL,
  sql,
} from 'drizzle-orm'
import { alias } from 'drizzle-orm/pg-core'
import type { DbOrTx } from '@/lib/db/types'
import { withoutSecrets } from '@/lib/mothership/sources/content'
import type { SourceAccountConnection } from '@/lib/mothership/sources/session'
import {
  inheritsAccess,
  type SourceNode,
  type SourceProvider,
  type SourceRef,
} from '@/lib/mothership/sources/types'

export type SourceItemRow = typeof assistantSourceItem.$inferSelect

const WRITE_BATCH = 500
const NAME_LENGTH = 1000
const logger = createLogger('AssistantSourceItems')

const ITEM_LEASE_MS = 10 * 60_000
const POSTPONED_AT_ONCE = 5_000
/** How far ahead of the queue someone's own reading puts an item. */
const EXPEDITED_MS = 24 * 60 * 60_000
/** Ahead of everything else that is due, since someone may still read what they no longer can open. */
const FIRST_IN_LINE = new Date(0)
/** People join a place or a page together, so it is given their new access once for all of them. */
const JOIN_DELAY_MS = 10 * 60_000

const item = assistantSourceItem
const observation = assistantSourceObservation
const account = assistantSourceAccount

const timeOf = (at: Date | null) => sql`${sql.param(at, item.refreshAt)}::timestamp`

const dueBy = (at: Date): SQL => sql`CASE
  WHEN ${item.leaseToken} IS NOT NULL AND NOT ${item.requestedWhileHeld} THEN ${timeOf(at)}
  WHEN ${item.refreshAt} IS NULL OR ${item.refreshAt} > ${timeOf(at)} THEN ${timeOf(at)}
  ELSE ${item.refreshAt} END`

/**
 * Makes an item due by `at`, or sooner if it already is. While a worker holds it, the request is
 * also flagged, so that finishing keeps it whatever the worker decided: comparing due times cannot
 * tell, since a request can name the very time the item was claimed at.
 */
const requestBy = (at: Date) => ({
  refreshAt: dueBy(at),
  requestedWhileHeld: sql`${item.leaseToken} IS NOT NULL OR ${item.requestedWhileHeld}`,
})

/** Where an item is, and what its queue is kept by. */
export interface SourceScope {
  organizationId: string
  provider: string
  tenant: string
}

export const inScope = ({ organizationId, provider, tenant }: SourceScope) =>
  and(eq(item.organizationId, organizationId), eq(item.provider, provider), eq(item.tenant, tenant))

const identityOf = ({ tenant, type, externalId }: SourceRef & { tenant: string }) =>
  JSON.stringify([tenant, type, externalId])

/**
 * What a listing says of an item, as it is stored: a place's name and details without the
 * credentials people paste into them.
 */
function valuesOf(node: SourceNode) {
  return {
    parentType: node.parent?.type ?? null,
    parentExternalId: node.parent?.externalId ?? null,
    /** A document's title comes from the document each time it is read, so none is kept here. */
    name: node.document
      ? node.externalId
      : truncateAtCodePoint(
          withoutSecrets(sanitizeForJsonb(node.name)).trim() || node.externalId,
          NAME_LENGTH - 3
        ),
    meta: node.meta
      ? sanitizeValueForJsonb(
          Object.fromEntries(
            Object.entries(node.meta).map(([key, value]) => [key, withoutSecrets(value)])
          )
        )
      : null,
    version: node.version,
  }
}

const isSame = (row: SourceItemRow, values: ReturnType<typeof valuesOf>) =>
  row.status === 'active' &&
  row.parentType === values.parentType &&
  row.parentExternalId === values.parentExternalId &&
  row.name === values.name &&
  row.version === values.version &&
  canonicalJson(row.meta) === canonicalJson(values.meta)

/** The stored items that some nodes name, by identity. */
export async function findItems(
  tx: DbOrTx,
  organizationId: string,
  provider: string,
  nodes: ReadonlyArray<SourceRef & { tenant: string }>
): Promise<Map<string, SourceItemRow>> {
  const identities = nodes.map(({ externalId, type, tenant }) => ({
    external_id: externalId,
    type,
    tenant,
  }))
  const named = sql`jsonb_to_recordset(${JSON.stringify(identities)}::jsonb)
    AS named(external_id text, type text, tenant text)`
  const rows = await tx
    .select(getTableColumns(item))
    .from(item)
    .innerJoin(
      named,
      sql`${item.organizationId} = ${organizationId} AND ${item.provider} = ${provider}
        AND ${item.externalId} = named.external_id AND ${item.type} = named.type
        AND ${item.tenant} = named.tenant`
    )
  return new Map(rows.map((row) => [identityOf(row), row]))
}

/** An item that a listing found and nobody has seen go since. */
export async function findActiveItem(
  { organizationId, provider, tenant }: SourceScope,
  ref: SourceRef
): Promise<SourceItemRow | undefined> {
  const found = await findItems(db, organizationId, provider, [{ ...ref, tenant }])
  const [row] = found.values()
  return row?.status === 'active' ? row : undefined
}

/** The account that saw something, and the listing it saw it in. */
export interface SourceWitness {
  id: string
  runId: string
}

interface ListingScope {
  organizationId: string
  provider: SourceProvider
  /** The account whose listing or read this is. Without one, it is no evidence of anyone's access. */
  account?: SourceWitness
}

/**
 * Records one page of what a provider listed, and that the account can see it. Documents that are
 * new or changed become due. Writes only what differs, since most of a listing says nothing new.
 * Returns the items' ids, and how many of them changed.
 */
export async function recordNodes(
  tx: DbOrTx,
  { organizationId, provider, account: witness }: ListingScope,
  nodes: readonly SourceNode[]
): Promise<{ ids: string[]; changed: number }> {
  const unique = [...new Map(nodes.map((node) => [identityOf(node), node])).entries()]
    .sort(([a], [b]) => compareStrings(a, b))
    .map(([, node]) => node)
  const ids: string[] = []
  let changed = 0
  for (const batch of chunkArray(unique, WRITE_BATCH)) {
    const known = await findItems(tx, organizationId, provider.key, batch)
    const now = new Date()
    const differing = batch.flatMap((node) => {
      const row = known.get(identityOf(node))
      const values = valuesOf(node)
      const isDue = node.document
        ? row?.deliveredVersion !== node.version
        : inheritsAccess(provider) && row?.status !== 'active'
      if (row && isSame(row, values) && (!isDue || row.refreshAt)) return []
      return [
        {
          ...values,
          id: row?.id ?? generateId(),
          organizationId,
          provider: provider.key,
          tenant: node.tenant,
          type: node.type,
          externalId: node.externalId,
          isDocument: node.document,
          refreshAt: isDue ? now : null,
        },
      ]
    })
    if (differing.length) {
      const written = await tx
        .insert(item)
        .values(differing)
        .onConflictDoUpdate({
          target: [item.organizationId, item.provider, item.externalId, item.type, item.tenant],
          set: {
            parentType: sql`excluded.parent_type`,
            parentExternalId: sql`excluded.parent_external_id`,
            name: sql`excluded.name`,
            meta: sql`excluded.meta`,
            version: sql`excluded.version`,
            status: 'active',
            refreshAt: sql`CASE WHEN excluded.refresh_at IS NULL THEN ${item.refreshAt}
              ELSE ${dueBy(now)} END`,
            requestedWhileHeld: sql`${item.requestedWhileHeld} OR (excluded.refresh_at IS NOT NULL
              AND ${item.leaseToken} IS NOT NULL)`,
          },
        })
        .returning({ id: item.id })
      changed += written.length
      ids.push(...written.map((row) => row.id))
    }
    const rewritten = new Set(differing.map((values) => values.id))
    for (const row of known.values()) if (!rewritten.has(row.id)) ids.push(row.id)
    /**
     * A document a worker holds, found again by a listing, is asked for again, changed or not: the
     * worker may be about to take it for gone by an older read.
     */
    const held = [...known.values()]
      .filter((row) => row.isDocument && row.leaseExpiresAt && row.leaseExpiresAt > now)
      .map((row) => row.id)
    if (held.length)
      await tx
        .update(item)
        .set(requestBy(now))
        .where(and(inArray(item.id, held), isNotNull(item.leaseToken)))
  }
  if (witness) await observeItems(tx, provider, witness, ids)
  return { ids, changed }
}

/**
 * Records that an account can see some items; those it could not before become due after a short
 * wait, so that people joining together are passed on as one change. A document that takes its
 * place's access is left out, being covered by what is recorded of the place. Returns how many the
 * account could not see before.
 */
export async function observeItems(
  tx: DbOrTx,
  provider: SourceProvider,
  witness: SourceWitness,
  itemIds: string[]
): Promise<number> {
  let newlySeen = 0
  /**
   * The listing on now, as the account's row says when this is written, so what was seen outside
   * the listing counts for it, whatever run the caller last knew of.
   */
  const runId = sql<string>`coalesce(
    (SELECT ${account.syncState} ->> 'runId' FROM ${account} WHERE ${account.id} = ${witness.id}),
    ${witness.runId}
  )`
  for (const batch of chunkArray([...itemIds].sort(compareStrings), WRITE_BATCH)) {
    const seen = await tx
      .insert(observation)
      .select(
        tx
          .select({
            itemId: item.id,
            accountId: sql<string>`${witness.id}`.as('account_id'),
            runId: runId.as('run_id'),
          })
          .from(item)
          .where(
            and(
              inArray(item.id, batch),
              /** Only the account's own organization's items. */
              sql`${item.organizationId} = (SELECT ${account.organizationId} FROM ${account}
                WHERE ${account.id} = ${witness.id})`,
              inheritsAccess(provider) ? eq(item.isDocument, false) : undefined
            )
          )
          .orderBy(asc(item.id))
      )
      .onConflictDoUpdate({
        target: [observation.itemId, observation.accountId],
        set: { runId: sql`excluded.run_id` },
      })
      .returning({
        itemId: observation.itemId,
        added: sql<boolean>`(xmax = 0)`,
      })
    const added = seen.flatMap((row) => (row.added ? [row.itemId] : []))
    newlySeen += added.length
    if (added.length)
      await tx
        .update(item)
        .set(requestBy(new Date(Date.now() + JOIN_DELAY_MS)))
        .where(
          and(
            inArray(item.id, added),
            inheritsAccess(provider) ? undefined : eq(item.isDocument, true)
          )
        )
  }
  return newlySeen
}

/**
 * Drops some of what an account was seen to have, and puts the items first in line. Where the
 * memory already took the account's access back by itself, only items nobody has left are due.
 */
export async function dropObservations(
  tx: DbOrTx,
  accountId: string,
  which:
    { itemId: string } | { notSeenIn: string[]; limit: number } | { forgotten: true; limit: number }
): Promise<number> {
  const mine = eq(observation.accountId, accountId)
  const chosen =
    'itemId' in which
      ? and(mine, eq(observation.itemId, which.itemId))
      : and(
          mine,
          inArray(
            observation.itemId,
            tx
              .select({ itemId: observation.itemId })
              .from(observation)
              .where(
                and(
                  mine,
                  'notSeenIn' in which ? notInArray(observation.runId, which.notSeenIn) : undefined
                )
              )
              .limit(which.limit)
          )
        )
  const dropped = await tx.delete(observation).where(chosen).returning({ id: observation.itemId })
  const itemIds = dropped.map((row) => row.id)
  for (const batch of chunkArray(itemIds, WRITE_BATCH * 10))
    await tx
      .update(item)
      .set(requestBy(FIRST_IN_LINE))
      .where(
        and(
          inArray(item.id, batch),
          'forgotten' in which
            ? sql`NOT EXISTS (
                SELECT 1 FROM ${observation} JOIN ${account} ON ${account.id} = ${observation.accountId}
                WHERE ${observation.itemId} = ${item.id} AND ${account.status} = 'active'
              )`
            : undefined
        )
      )
  return dropped.length
}

/**
 * Steps from one source to the next through the due index, however long each one's queue is, with
 * when the oldest of its items is due.
 */
function eachSource(): SQL {
  const next = (after: SQL) => sql`(
    SELECT organization_id, provider, tenant, refresh_at FROM ${item}
    WHERE refresh_at IS NOT NULL ${after}
    ORDER BY organization_id, provider, tenant, refresh_at LIMIT 1
  )`
  return sql`WITH RECURSIVE source AS (
    ${next(sql``)}
    UNION ALL
    SELECT following.* FROM source, LATERAL ${next(
      sql`AND (organization_id, provider, tenant) > (source.organization_id, source.provider, source.tenant)`
    )} AS following
  )`
}

/**
 * The sources that have something due, the one whose oldest due item has waited longest first: one
 * that is worked on moves on through its queue, so however many keep work due, no source is left
 * out of every run.
 */
export async function listDueSources(limit?: number): Promise<SourceScope[]> {
  const rows = await db.execute<{
    organization_id: string
    provider: string
    tenant: string
  }>(sql`${eachSource()}
    SELECT organization_id, provider, tenant FROM source
    WHERE refresh_at <= ${timeOf(new Date())}
    ORDER BY refresh_at, random()
    ${limit ? sql`LIMIT ${limit}` : sql``}`)
  return [...rows].map(({ organization_id, provider, tenant }) => ({
    organizationId: organization_id,
    provider,
    tenant,
  }))
}

/** Whether any source has something due, which stops at the first one found. */
export async function hasDueSource(): Promise<boolean> {
  const rows = await db.execute(sql`${eachSource()}
    SELECT 1 FROM source WHERE refresh_at <= ${timeOf(new Date())} LIMIT 1`)
  return [...rows].length > 0
}

/**
 * Puts off some of what is due at a source that cannot be worked on now, such as one whose
 * organization has the feature off, so that no worker is started for it each minute.
 */
export async function postponeSource(scope: SourceScope, until: Date): Promise<void> {
  const now = new Date()
  const some = db
    .select({ id: item.id })
    .from(item)
    .where(
      and(
        inScope(scope),
        lte(item.refreshAt, now),
        or(isNull(item.leaseExpiresAt), lt(item.leaseExpiresAt, now))
      )
    )
    .limit(POSTPONED_AT_ONCE)
  await db.update(item).set({ refreshAt: until }).where(inArray(item.id, some))
}

/** Claims some of what is due at one source for one worker. */
export async function claimDueItems(scope: SourceScope, limit: number): Promise<SourceItemRow[]> {
  const now = new Date()
  const due = db
    .select({ id: item.id })
    .from(item)
    .where(
      and(
        inScope(scope),
        lte(item.refreshAt, now),
        or(isNull(item.leaseExpiresAt), lt(item.leaseExpiresAt, now))
      )
    )
    .orderBy(asc(item.refreshAt))
    .limit(limit)
    .for('update', { skipLocked: true })
  return lease(inArray(item.id, due), now)
}

/** Claims one item for someone who is waiting for it. Nothing when a worker already has it. */
export async function claimItem(id: string): Promise<SourceItemRow | undefined> {
  const now = new Date()
  const [claimed] = await lease(
    and(eq(item.id, id), or(isNull(item.leaseExpiresAt), lt(item.leaseExpiresAt, now))),
    now
  )
  return claimed
}

const lease = (which: SQL | undefined, now: Date) =>
  db
    .update(item)
    .set({
      leaseToken: generateId(),
      leaseExpiresAt: new Date(now.getTime() + ITEM_LEASE_MS),
      requestedWhileHeld: false,
    })
    .where(which)
    .returning()

/** Moves a changed document ahead of what nobody waits for. */
export async function expediteItem(tx: DbOrTx, itemId: string): Promise<void> {
  await tx
    .update(item)
    .set(requestBy(new Date(Date.now() - EXPEDITED_MS)))
    .where(
      and(
        eq(item.id, itemId),
        eq(item.isDocument, true),
        sql`${item.deliveredVersion} IS DISTINCT FROM ${item.version}`
      )
    )
}

export type ItemChanges = Partial<
  Pick<
    typeof item.$inferInsert,
    | 'deliveredVersion'
    | 'deliveredAccess'
    | 'deliveredParts'
    | 'partsLeft'
    | 'progress'
    | 'status'
    | 'attempts'
    | 'refusals'
  >
>

/** What is recorded of an item that just succeeded: nothing has failed since. */
export const CLEARED = { attempts: 0, refusals: 0 } as const

/** What is on record of a document the memory holds nothing of. */
export const UNDELIVERED = {
  deliveredVersion: null,
  deliveredAccess: null,
  deliveredParts: 0,
  partsLeft: false,
} as const

/** Records what became of an item while its worker goes on holding it. */
export async function recordChanges(row: SourceItemRow, changes: ItemChanges): Promise<void> {
  await db
    .update(item)
    .set(changes)
    .where(and(eq(item.id, row.id), eq(item.leaseToken, row.leaseToken ?? '')))
}

/**
 * Ends a worker's hold on items, each due again when `next` says, or not at all for null. A request
 * made while the worker had an item stays, whatever it decided.
 */
export async function finishItems(
  claimed: readonly SourceItemRow[],
  next: Date | null | ((row: SourceItemRow) => Date | null),
  changes: ItemChanges = {}
): Promise<void> {
  if (!claimed.length) return
  const { status, ...rest } = changes
  const nextOf = typeof next === 'function' ? next : () => next
  const finished = claimed.map((row) => ({
    id: row.id,
    lease_token: row.leaseToken,
    next_at: nextOf(row)?.toISOString(),
  }))
  const held = sql`jsonb_to_recordset(${JSON.stringify(finished)}::jsonb)
    AS held(id text, lease_token text, next_at timestamp)`
  await db
    .update(item)
    .set({
      ...rest,
      /** One asked for again while held is not taken for gone by what the worker read: it is read anew. */
      ...(status && {
        status:
          status === 'gone'
            ? sql`CASE WHEN ${item.requestedWhileHeld} THEN 'active' ELSE 'gone' END`
            : status,
      }),
      refreshAt: sql`CASE WHEN ${item.requestedWhileHeld}
        THEN least(${item.refreshAt}, held.next_at) ELSE held.next_at END`,
      requestedWhileHeld: false,
      leaseToken: null,
      leaseExpiresAt: null,
    })
    .from(held)
    .where(sql`${item.id} = held.id AND ${item.leaseToken} = held.lease_token`)
}

/** Keeps a worker's hold while it lists a long place, and where that listing stands. */
export async function saveProgress(
  row: SourceItemRow,
  progress: AssistantSourceProgress
): Promise<boolean> {
  const kept = await db
    .update(item)
    .set({ progress, leaseExpiresAt: new Date(Date.now() + ITEM_LEASE_MS) })
    .where(and(eq(item.id, row.id), eq(item.leaseToken, row.leaseToken ?? '')))
    .returning({ id: item.id })
  return kept.length > 0
}

export interface SourceObserver extends SourceAccountConnection {
  id: string
  epoch: string
}

/** The most accounts the memory is told can open one document. */
export const MAX_ACCESS_TOKENS = 2000

/**
 * The connected accounts that can see each item now, the least recently borrowed first. A document
 * that takes its place's access is seen by whoever sees the place, so a place's are loaded once
 * for all of its documents. Each list keeps the first `MAX_ACCESS_TOKENS` by token, which is all
 * that can be passed on.
 */
export async function loadObservers(
  provider: SourceProvider,
  rows: readonly SourceItemRow[]
): Promise<Map<string, SourceObserver[]>> {
  const observers = new Map<string, SourceObserver[]>()
  if (!rows.length) return observers
  const place = alias(item, 'place')
  const targets = await db
    .select({
      itemId: item.id,
      seenAs: inheritsAccess(provider)
        ? sql<string | null>`CASE WHEN ${item.isDocument} THEN ${place.id} ELSE ${item.id} END`
        : item.id,
    })
    .from(item)
    .leftJoin(
      place,
      and(
        eq(item.isDocument, true),
        eq(place.organizationId, item.organizationId),
        eq(place.provider, item.provider),
        eq(place.tenant, item.tenant),
        eq(place.type, item.parentType),
        eq(place.externalId, item.parentExternalId)
      )
    )
    .where(
      inArray(
        item.id,
        rows.map((row) => row.id)
      )
    )
  const seenAs = [...new Set(targets.flatMap(({ seenAs }) => seenAs ?? []))]
  if (!seenAs.length) return observers
  const ranked = db
    .select({
      seenAs: sql<string>`${observation.itemId}`.as('seen_as'),
      id: account.id,
      organizationId: account.organizationId,
      userId: account.userId,
      credentialId: account.credentialId,
      accountToken: account.accountToken,
      epoch: account.epoch,
      lastUsedAt: account.lastUsedAt,
      rank: sql<number>`row_number() OVER (
        PARTITION BY ${observation.itemId} ORDER BY ${account.accountToken} COLLATE "C", ${account.id})`.as(
        'rank'
      ),
    })
    .from(observation)
    .innerJoin(account, eq(account.id, observation.accountId))
    .where(
      and(
        inArray(observation.itemId, seenAs),
        eq(account.status, 'active'),
        isNotNull(account.userId),
        isNotNull(account.credentialId)
      )
    )
    .as('ranked')
  const seen = await db
    .select({
      seenAs: ranked.seenAs,
      id: ranked.id,
      organizationId: ranked.organizationId,
      userId: ranked.userId,
      credentialId: ranked.credentialId,
      accountToken: ranked.accountToken,
      epoch: ranked.epoch,
      rank: ranked.rank,
    })
    .from(ranked)
    .where(lte(ranked.rank, MAX_ACCESS_TOKENS + 1))
    .orderBy(sql`${ranked.lastUsedAt} ASC NULLS FIRST`, asc(ranked.id))
  /**
   * An account being withdrawn as this runs is waited for: the withdrawal was stamped before it was
   * committed, so what is delivered with the account in it would otherwise look newer.
   */
  const ids = [...new Set(seen.map(({ id }) => id))]
  const active = new Set(
    ids.length
      ? (
          await db
            .select({ id: account.id })
            .from(account)
            .where(and(inArray(account.id, ids), eq(account.status, 'active')))
            .for('share')
        ).map(({ id }) => id)
      : []
  )
  const bySource = new Map<string, SourceObserver[]>()
  for (const { seenAs: source, userId, credentialId, rank, ...rest } of seen) {
    if (!userId || !credentialId || !active.has(rest.id)) continue
    if (rank > MAX_ACCESS_TOKENS) {
      logger.warn('More accounts can open an item than its access can name', {
        itemId: source,
      })
      continue
    }
    const known = bySource.get(source) ?? []
    known.push({ ...rest, userId, credentialId })
    bySource.set(source, known)
  }
  for (const { itemId, seenAs: source } of targets) {
    const found = source && bySource.get(source)
    if (found) observers.set(itemId, found)
  }
  return observers
}

/** A place's documents, as a condition. */
export function documentsIn(place: SourceItemRow): SQL | undefined {
  return and(
    inScope(place),
    eq(item.parentExternalId, place.externalId),
    eq(item.parentType, place.type),
    eq(item.isDocument, true)
  )
}

/** Puts some of a place's documents first in line. Returns how many, until there are none left. */
export async function makeDocumentsDue(place: SourceItemRow, limit: number): Promise<number> {
  const some = db
    .select({ id: item.id })
    .from(item)
    .where(
      and(
        documentsIn(place),
        eq(item.status, 'active'),
        /** One already first in line is asked again only while a worker holds it unasked. */
        sql`(${item.refreshAt} IS DISTINCT FROM ${timeOf(FIRST_IN_LINE)}
          OR (${item.leaseToken} IS NOT NULL AND NOT ${item.requestedWhileHeld}))`
      )
    )
    .limit(limit)
  const due = await db
    .update(item)
    .set(requestBy(FIRST_IN_LINE))
    .where(inArray(item.id, some))
    .returning({ id: item.id })
  return due.length
}

/**
 * Asks again for those of a place's documents a worker holds, which a retag of the place leaves to
 * it: the worker's save would be older than the retag, and taken for out of date.
 */
export async function requestHeldDocuments(place: SourceItemRow, access: string): Promise<void> {
  await db
    .update(item)
    .set(requestBy(FIRST_IN_LINE))
    .where(
      and(
        documentsIn(place),
        gt(item.leaseExpiresAt, new Date()),
        sql`${item.deliveredAccess} IS DISTINCT FROM ${access}`
      )
    )
}

/**
 * Asks for each of a place's documents the memory holds with other access than the place's, so that
 * each is retagged in its own claim, a part at a time however many there are.
 */
export async function requestUnmatchedDocuments(
  place: SourceItemRow,
  access: string
): Promise<void> {
  for (let after = ''; ;) {
    const some = await db
      .select({ id: item.id })
      .from(item)
      .where(
        and(
          documentsIn(place),
          gt(item.id, after),
          gt(item.deliveredParts, 0),
          ne(item.status, 'gone'),
          sql`${item.deliveredAccess} IS DISTINCT FROM ${access}`
        )
      )
      .orderBy(asc(item.id))
      .limit(POSTPONED_AT_ONCE)
    if (!some.length) return
    await requestItems(
      some.map(({ id }) => id),
      new Date()
    )
    after = some[some.length - 1].id
  }
}

/**
 * Records what became of items no worker holds, and asks for them again by a time, as when the
 * memory held something newer of them; null asks for nothing more.
 */
export async function requestItems(
  itemIds: string[],
  by: Date | null,
  changes: ItemChanges = {}
): Promise<void> {
  if (!itemIds.length || (!by && !Object.keys(changes).length)) return
  await db
    .update(item)
    .set({ ...changes, ...(by && requestBy(by)) })
    .where(inArray(item.id, itemIds))
}

/**
 * Whether an account was seen to reach an item: itself, or through its place where documents take
 * their place's access.
 */
export async function isSeenBy(
  provider: SourceProvider,
  accountId: string,
  row: SourceItemRow
): Promise<boolean> {
  const [seen] = await db
    .select({ itemId: observation.itemId })
    .from(observation)
    .where(
      and(
        eq(observation.accountId, accountId),
        or(
          eq(observation.itemId, row.id),
          inheritsAccess(provider) && row.parentType && row.parentExternalId
            ? sql`${observation.itemId} IN (SELECT ${item.id} FROM ${item}
                WHERE ${item.organizationId} = ${row.organizationId}
                  AND ${item.provider} = ${row.provider}
                  AND ${item.tenant} = ${row.tenant}
                  AND ${item.type} = ${row.parentType}
                  AND ${item.externalId} = ${row.parentExternalId})`
            : undefined
        )
      )
    )
    .limit(1)
  return seen !== undefined
}

/** Has a document read again first, though nothing says it changed. */
export async function makeItemReadAgain(itemId: string): Promise<void> {
  await db
    .update(item)
    .set({
      ...requestBy(FIRST_IN_LINE),
      progress: sql`jsonb_set(coalesce(${item.progress}, '{}'::jsonb), '{rereadAt}',
        to_jsonb(${FIRST_IN_LINE.toISOString()}::text))`,
    })
    .where(eq(item.id, itemId))
}

/** Has an item looked at again, for what changed while it was being delivered. */
export const makeItemDue = (itemId: string): Promise<void> => requestItems([itemId], FIRST_IN_LINE)
