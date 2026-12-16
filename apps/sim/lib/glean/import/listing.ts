import { db } from '@sim/db'
import { gleanImportItem } from '@sim/db/schema'
import { and, eq, sql } from 'drizzle-orm'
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
import { itemFailed, itemMatches } from '@/lib/glean/import/conditions'
import type { GleanImportSection } from '@/lib/glean/import/ledger'
import { readImport } from '@/lib/glean/import/runs'
import type { GleanImportPerson } from '@/lib/glean/import/writer'

const PAGE_SIZE = 50
/** A search or a filter reads all of one person's items of a section: no index narrows either. */
const LIST_TIMEOUT_MS = 5_000

const columns = {
  id: gleanImportItem.id,
  kind: gleanImportItem.kind,
  section: gleanImportItem.section,
  title: gleanImportItem.title,
  sourceUrl: gleanImportItem.sourceUrl,
  selected: gleanImportItem.selected,
  status: gleanImportItem.status,
  goneAt: gleanImportItem.goneAt,
  failed: itemFailed,
  reason: gleanImportItem.reason,
  detail: gleanImportItem.detail,
  previewNotes: gleanImportItem.previewNotes,
  notes: gleanImportItem.notes,
  gleanCreatedAt: gleanImportItem.gleanCreatedAt,
  gleanUpdatedAt: gleanImportItem.gleanUpdatedAt,
  simObjectType: gleanImportItem.simObjectType,
  simObjectId: gleanImportItem.simObjectId,
  conflictObjectId: gleanImportItem.conflictObjectId,
  importedAt: gleanImportItem.importedAt,
  sortCursor: preciseTimestampText(gleanImportItem.sortAt),
} as const

interface CursorRow {
  id: string
  sortCursor: string
}

const keys = [
  preciseTimestampKey(gleanImportItem.sortAt, (row) => row.sortCursor),
  textKey(gleanImportItem.id, (row) => row.id),
] as const satisfies readonly KeysetKey<CursorRow>[]

export interface GleanItemsQuery {
  section: GleanImportSection
  filter?: GleanImportItemView
  search?: string
  cursorKeys?: CursorKey[]
}

/** One page of a person's items in one section, newest first. */
export async function listItems(
  person: GleanImportPerson,
  { section, filter, search, cursorKeys }: GleanItemsQuery
) {
  const own = await readImport(person)
  if (!own) return { data: [], nextCursorKeys: null }
  const rows = await db.transaction(async (tx) => {
    await tx.execute(sql`SELECT set_config('statement_timeout', ${String(LIST_TIMEOUT_MS)}, true)`)
    return tx
      .select(columns)
      .from(gleanImportItem)
      .where(
        and(
          eq(gleanImportItem.importId, own.id),
          eq(gleanImportItem.section, section),
          filter && itemMatches(filter),
          searchFilter(gleanImportItem.title, search),
          resumeKeyset(keys, cursorKeys, 'desc')
        )
      )
      .orderBy(...keysetOrderBy(keys, 'desc'))
      .limit(PAGE_SIZE + 1)
  })
  return keysetPage(keys, rows, PAGE_SIZE)
}
