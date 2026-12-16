import { type ImportSource, sourceImport, sourceImportItem, sourceImportRun } from '@sim/db/schema'
import {
  and,
  eq,
  inArray,
  isNotNull,
  isNull,
  ne,
  not,
  or,
  type SQL,
  type SQLWrapper,
  sql,
} from 'drizzle-orm'
import type { GleanImportItemView } from '@/lib/api/contracts/glean-import'
import {
  GLEAN_EDITED_IN_SIM_REASON,
  GLEAN_FAIL_REASONS,
  GLEAN_FIXABLE_SKIP_REASONS,
  GLEAN_WAIT_REASONS,
} from '@/lib/glean/import/ledger'
import type { GleanImportPerson } from '@/lib/glean/import/writer'

/** Which of the sources Sim imports from this is. It is in every query that finds an import. */
export const IMPORT_SOURCE: ImportSource = 'glean'

/**
 * Whose import it is, and who is acting. Without a scope it is the person's own. With
 * `organization` it is the organization's, and the person is the admin who runs it.
 */
export interface GleanImportActor extends GleanImportPerson {
  scope?: 'organization'
}

/** The actor's import from here, the only one anything is ever found through. */
export function ownImport({ organizationId, userId, scope }: GleanImportActor): SQL | undefined {
  return and(
    eq(sourceImport.organizationId, organizationId),
    eq(sourceImport.source, IMPORT_SOURCE),
    scope === 'organization'
      ? eq(sourceImport.scope, 'organization')
      : eq(sourceImport.userId, userId)
  )
}

/**
 * The person has asked for an import, rather than only looked. From then on it is kept up to date,
 * even if it has yet to get to its end.
 */
export const askedToImport = sql<boolean>`EXISTS (SELECT 1 FROM ${sourceImportRun} AS asked WHERE asked.import_id = ${sourceImport.id} AND asked.trigger <> 'preview')`

/** How many of the rows being counted this is true of. */
export function tally(condition: SQLWrapper | undefined): SQL<number> {
  return sql<number>`(count(*) FILTER (WHERE ${condition}))::int`
}

/**
 * What an item's record means, for every query that asks. An imported item keeps its status when a
 * later update fails or has to wait, so only its reason tells.
 */

/** Its last attempt failed. */
export const itemFailed = sql<boolean>`(${or(
  eq(sourceImportItem.status, 'failed'),
  and(
    eq(sourceImportItem.status, 'imported'),
    inArray(sourceImportItem.reason, [...GLEAN_FAIL_REASONS])
  )
)}) IS TRUE`

/** The person may have it tried again: it failed, or was left out for a reason they can put right. */
export const itemMayBeRetried = or(
  itemFailed,
  inArray(sourceImportItem.reason, [...GLEAN_FIXABLE_SKIP_REASONS])
)

/** Trying it again may help: not so for one that failed for its size, or that Glean no longer lists. */
export const itemRetryable = and(
  itemMayBeRetried,
  sql`${sourceImportItem.reason} IS DISTINCT FROM 'too_large'`,
  sourceImportItem.selected,
  isNull(sourceImportItem.goneAt)
)

/** Its last attempt has to be made again later. */
export const itemWaiting = sql<boolean>`(${or(
  eq(sourceImportItem.status, 'waiting'),
  and(
    eq(sourceImportItem.status, 'imported'),
    inArray(sourceImportItem.reason, [...GLEAN_WAIT_REASONS])
  )
)}) IS TRUE`

/** It has a Sim object, whatever happened to it later. */
export const itemHasObject = isNotNull(sourceImportItem.simObjectId)

/**
 * Glean has changed it since, and the person's edit of it in Sim was left alone. A later attempt
 * that fails or waits takes the reason's place, but a copy beside it still tells.
 */
export const itemKeptSimEdit = sql<boolean>`(${and(
  eq(sourceImportItem.status, 'imported'),
  or(
    eq(sourceImportItem.reason, GLEAN_EDITED_IN_SIM_REASON),
    isNotNull(sourceImportItem.conflictObjectId)
  )
)}) IS TRUE`

/** It is in Sim and nothing is owed on it. */
export const itemUpToDate = and(
  eq(sourceImportItem.status, 'imported'),
  not(itemFailed),
  not(itemWaiting)
)

/** Neither gone from Glean nor deleted in Sim, which ends it whatever is ticked. */
export const itemLive = and(
  ne(sourceImportItem.status, 'deleted_in_sim'),
  isNull(sourceImportItem.goneAt)
)

/** Literal, as in the partial index it has to match. */
export const itemPending = sql`${sourceImportItem.pending}`

/** Literal, as in the partial index it has to match. */
export const runUnfinished = sql`${sourceImportRun.status} IN ('queued', 'running', 'paused')`

export function itemMatches(filter: GleanImportItemView): SQL | undefined {
  switch (filter) {
    case 'imported':
      return itemHasObject
    case 'failed':
      return itemFailed
    case 'waiting':
      return itemWaiting
    case 'skipped':
      return eq(sourceImportItem.status, 'skipped')
    case 'deleted_in_sim':
      return eq(sourceImportItem.status, 'deleted_in_sim')
    case 'kept_sim_edit':
      return itemKeptSimEdit
  }
}
