import { db } from '@sim/db'
import { sourceImportItem } from '@sim/db/schema'
import { and, eq, inArray, type SQL, sql } from 'drizzle-orm'
import type { GleanImportItemView } from '@/lib/api/contracts/glean-import'
import {
  type CursorKey,
  type KeysetKey,
  keysetOrderBy,
  keysetPage,
  preciseTimestampKey,
  preciseTimestampText,
  resumeKeyset,
  searchFilter,
  textKey,
} from '@/lib/api/list-query'
import {
  type GleanImportActor,
  itemFailed,
  itemMatches,
  itemRelevant,
  itemRetryable,
  itemStatusNow,
  itemWrittenVersion,
} from '@/lib/glean/import/conditions'
import { GLEAN_IMPORT_PAGE_SIZE, type GleanImportSection } from '@/lib/glean/import/ledger'
import { readImport } from '@/lib/glean/import/runs'

/** A search or a filter reads all of one person's items of a section: no index narrows either. */
const LIST_TIMEOUT_MS = 5_000

const columns = {
  id: sourceImportItem.id,
  kind: sourceImportItem.kind,
  section: sourceImportItem.section,
  title: sourceImportItem.title,
  sourceUrl: sourceImportItem.sourceUrl,
  ownerEmail: sourceImportItem.ownerEmail,
  selected: sourceImportItem.selected,
  status: sourceImportItem.status,
  statusNow: itemStatusNow,
  goneAt: sourceImportItem.goneAt,
  failed: itemFailed,
  retryable: sql<boolean>`(${itemRetryable}) IS TRUE`,
  reason: sourceImportItem.reason,
  detail: sourceImportItem.detail,
  previewNotes: sourceImportItem.previewNotes,
  notes: sourceImportItem.notes,
  sourceCreatedAt: sourceImportItem.sourceCreatedAt,
  sourceUpdatedAt: sourceImportItem.sourceUpdatedAt,
  simObjectType: sourceImportItem.simObjectType,
  simObjectId: sourceImportItem.simObjectId,
  simRevision: sourceImportItem.simRevision,
  version: itemWrittenVersion,
  conflictObjectId: sourceImportItem.conflictObjectId,
  importedAt: sourceImportItem.importedAt,
  sortCursor: preciseTimestampText(sourceImportItem.sortAt),
} as const

interface CursorRow {
  id: string
  sortCursor: string
}

const keys = [
  preciseTimestampKey(sourceImportItem.sortAt, (row) => row.sortCursor),
  textKey(sourceImportItem.id, (row) => row.id),
] as const satisfies readonly KeysetKey<CursorRow>[]

export interface GleanItemsQuery {
  section: GleanImportSection
  filter?: GleanImportItemView
  search?: string
  cursorKeys?: CursorKey[]
  /** Items on a page. */
  limit?: number
  /** Narrows it further than a filter a person can ask for. */
  where?: SQL
}

/** One page of an import's items in one section, newest first. */
export async function listItems(
  actor: GleanImportActor,
  { section, filter, search, cursorKeys, limit = GLEAN_IMPORT_PAGE_SIZE, where }: GleanItemsQuery
) {
  const own = await readImport(actor)
  if (!own) return { data: [], nextCursorKeys: null }
  const rows = await db.transaction(async (tx) => {
    await tx.execute(sql`SELECT set_config('statement_timeout', ${String(LIST_TIMEOUT_MS)}, true)`)
    return tx
      .select(columns)
      .from(sourceImportItem)
      .where(
        and(
          eq(sourceImportItem.importId, own.id),
          eq(sourceImportItem.section, section),
          // An admin's results also say what had gone before it could be brought.
          actor.scope === 'organization' ? undefined : itemRelevant,
          filter && itemMatches(filter),
          where,
          searchFilter(sourceImportItem.title, search),
          resumeKeyset(keys, cursorKeys, 'desc')
        )
      )
      .orderBy(...keysetOrderBy(keys, 'desc'))
      .limit(limit + 1)
  })
  return keysetPage(keys, rows, limit)
}

/** The kinds of these items of an import. */
export async function kindsOfItems(actor: GleanImportActor, itemIds: string[]): Promise<string[]> {
  if (itemIds.length === 0) return []
  const own = await readImport(actor)
  if (!own) return []
  const rows = await db
    .selectDistinct({ kind: sourceImportItem.kind })
    .from(sourceImportItem)
    .where(and(eq(sourceImportItem.importId, own.id), inArray(sourceImportItem.id, itemIds)))
  return rows.map(({ kind }) => kind)
}
