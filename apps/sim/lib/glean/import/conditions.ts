import { gleanImport, gleanImportItem, gleanImportRun } from '@sim/db/schema'
import {
  and,
  eq,
  inArray,
  isNotNull,
  isNull,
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
  GLEAN_WAIT_REASONS,
} from '@/lib/glean/import/ledger'
import type { GleanImportPerson } from '@/lib/glean/import/writer'

/** A person's own import, which is the only one anything of theirs is ever found through. */
export function ownImport({ organizationId, userId }: GleanImportPerson): SQL | undefined {
  return and(eq(gleanImport.organizationId, organizationId), eq(gleanImport.userId, userId))
}

/**
 * The person has asked for an import, rather than only looked. From then on it is kept up to date,
 * even if it has yet to get to its end.
 */
export const askedToImport = sql<boolean>`EXISTS (SELECT 1 FROM ${gleanImportRun} AS asked WHERE asked.import_id = ${gleanImport.id} AND asked.trigger <> 'preview')`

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
  eq(gleanImportItem.status, 'failed'),
  and(
    eq(gleanImportItem.status, 'imported'),
    inArray(gleanImportItem.reason, [...GLEAN_FAIL_REASONS])
  )
)}) IS TRUE`

/** Trying it again may help: not so for one that failed for its size, or that Glean no longer lists. */
export const itemRetryable = and(
  itemFailed,
  sql`${gleanImportItem.reason} IS DISTINCT FROM 'too_large'`,
  gleanImportItem.selected,
  isNull(gleanImportItem.goneAt)
)

/** Its last attempt has to be made again later. */
export const itemWaiting = sql<boolean>`(${or(
  eq(gleanImportItem.status, 'waiting'),
  and(
    eq(gleanImportItem.status, 'imported'),
    inArray(gleanImportItem.reason, [...GLEAN_WAIT_REASONS])
  )
)}) IS TRUE`

/** It has a Sim object, whatever happened to it later. */
export const itemHasObject = isNotNull(gleanImportItem.simObjectId)

/**
 * Glean has changed it since, and the person's edit of it in Sim was left alone. A later attempt
 * that fails or waits takes the reason's place, but a copy beside it still tells.
 */
export const itemKeptSimEdit = sql<boolean>`(${and(
  eq(gleanImportItem.status, 'imported'),
  or(
    eq(gleanImportItem.reason, GLEAN_EDITED_IN_SIM_REASON),
    isNotNull(gleanImportItem.conflictObjectId)
  )
)}) IS TRUE`

/** It is in Sim and nothing is owed on it. */
export const itemUpToDate = and(
  eq(gleanImportItem.status, 'imported'),
  not(itemFailed),
  not(itemWaiting)
)

/** Literal, as in the partial index it has to match. */
export const itemPending = sql`${gleanImportItem.pending}`

/** Literal, as in the partial index it has to match. */
export const runUnfinished = sql`${gleanImportRun.status} IN ('queued', 'running', 'paused')`

export function itemMatches(filter: GleanImportItemView): SQL | undefined {
  switch (filter) {
    case 'imported':
      return itemHasObject
    case 'failed':
      return itemFailed
    case 'waiting':
      return itemWaiting
    case 'skipped':
      return eq(gleanImportItem.status, 'skipped')
    case 'deleted_in_sim':
      return eq(gleanImportItem.status, 'deleted_in_sim')
    case 'kept_sim_edit':
      return itemKeptSimEdit
  }
}
