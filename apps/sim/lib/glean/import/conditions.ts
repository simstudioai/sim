import {
  type ImportSource,
  meeting,
  simLink,
  sourceImport,
  sourceImportItem,
  type SourceImportItemStatus,
  sourceImportRun,
  workspaceFiles,
} from '@sim/db/schema'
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
  sql,
  type SQLWrapper,
} from 'drizzle-orm'
import type { AnyPgTable } from 'drizzle-orm/pg-core'
import type { GleanImportItemView } from '@/lib/api/contracts/glean-import'
import { fileRevisionSql } from '@/lib/glean/import/files/revision'
import {
  GLEAN_EDITED_IN_SIM_REASON,
  GLEAN_FAIL_REASONS,
  GLEAN_FIXABLE_SKIP_REASONS,
  GLEAN_STEP_DONE,
  GLEAN_WAIT_REASONS,
  type GleanImportNote,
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

/** Its last attempt has to be made again later. */
export const itemWaiting = sql<boolean>`(${or(
  eq(sourceImportItem.status, 'waiting'),
  and(
    eq(sourceImportItem.status, 'imported'),
    inArray(sourceImportItem.reason, [...GLEAN_WAIT_REASONS])
  )
)}) IS TRUE`

const NEEDS_INSTRUCTIONS: GleanImportNote = 'instructions_missing'
const GAVE_IN_PART: GleanImportNote = 'messages_missing'

/** Whether its row in a table is there and not in the trash. */
const stillIn = (
  table: AnyPgTable,
  live = sql`true`,
  id: SQLWrapper = sourceImportItem.simObjectId
) => sql`EXISTS (SELECT 1 FROM ${table} AS object WHERE object.id = ${id} AND ${live})`
const notTrashed = sql`object.deleted_at IS NULL`

/**
 * What it became is in Sim now. Looked up, since the record hears of a deletion only when an import
 * next has something to write to it, and never hears that it was restored.
 */
export const itemInSim = sql<boolean>`(CASE ${sourceImportItem.simObjectType}
  WHEN 'workspace_file' THEN ${stillIn(workspaceFiles, notTrashed)}
  WHEN 'meeting' THEN ${stillIn(meeting, notTrashed)}
  WHEN 'sim_link' THEN ${stillIn(simLink)}
  ELSE ${sourceImportItem.simObjectId} IS NOT NULL AND ${sourceImportItem.status} <> 'deleted_in_sim'
END)`

/** What its notes tell of is in Sim now: the copy beside an edited file, once there is one. */
export const itemNotedInSim = sql<boolean>`(CASE
  WHEN ${sourceImportItem.simObjectType} = 'workspace_file' AND ${sourceImportItem.conflictObjectId} IS NOT NULL
    THEN ${stillIn(workspaceFiles, notTrashed, sourceImportItem.conflictObjectId)}
  ELSE ${itemInSim}
END)`

/** It came over and was deleted in Sim since. */
export const itemDeletedInSim = sql<boolean>`((${sourceImportItem.simObjectId} IS NOT NULL OR ${sourceImportItem.status} = 'deleted_in_sim') AND NOT ${itemInSim})`

/** Its status, with what has been deleted or restored in Sim since it was recorded. */
export const itemStatusNow = sql<SourceImportItemStatus>`(CASE
  WHEN ${itemDeletedInSim} THEN 'deleted_in_sim'
  WHEN ${sourceImportItem.status} = 'deleted_in_sim' THEN 'imported'
  ELSE ${sourceImportItem.status}
END)`

/** It has a Sim object, whatever happened to it later. */
export const itemHasObject = isNotNull(sourceImportItem.simObjectId)

/**
 * Glean has changed it since, and the person's edit of it in Sim was left alone. A later attempt
 * that fails or waits takes the reason's place, but a copy beside it still tells.
 */
export const itemKeptSimEdit = sql<boolean>`(${and(
  eq(itemStatusNow, 'imported'),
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

/**
 * Worth telling a person of: Glean lists it, or it came over while Glean did. Of anything else there
 * is nothing in Sim and nothing they could still pick or try again.
 */
export const itemRelevant = or(isNull(sourceImportItem.goneAt), itemHasObject)

/** Literal, as in the partial index it has to match. */
export const itemPending = sql`${sourceImportItem.pending}`

/** It is a file in Sim, saved by nobody since the import wrote it. Opening it does not count. */
const itemFileUntouched = stillIn(
  workspaceFiles,
  sql`${notTrashed} AND ${fileRevisionSql(sql`object.content_updated_at`)} = ${sourceImportItem.simRevision}`
)

const hasNote = (note: string) => sql`${sourceImportItem.notes} ? ${note}`

/**
 * A chat in Sim that Glean gave only in part, which it may give whole later without showing a
 * change.
 */
export const itemCameInPart = and(hasNote(GAVE_IN_PART), itemNotedInSim)

/**
 * The person may have it tried again: it failed, was left out for a reason they can put right, or
 * came over only in part.
 */
export const itemMayBeRetried = or(
  itemFailed,
  itemCameInPart,
  inArray(sourceImportItem.reason, [...GLEAN_FIXABLE_SKIP_REASONS])
)

/** Trying it again may help: not so for one that failed for its size, or that Glean no longer lists. */
export const itemRetryable = and(
  itemMayBeRetried,
  sql`${sourceImportItem.reason} IS DISTINCT FROM 'too_large'`,
  sourceImportItem.selected,
  isNull(sourceImportItem.goneAt)
)

/**
 * What tells one write of an item from the next: the revisions the import recorded for its object
 * and for the copy beside it. Null before the first. An edit in Sim does not change it.
 */
export const itemWrittenVersion = sql<
  string | null
>`(CASE WHEN ${itemHasObject} THEN concat_ws('|', ${sourceImportItem.simRevision}, ${sourceImportItem.conflictRevision}) END)`

/** An item's notes with one more mark among them, once. */
export function notesWith(mark: string): SQL {
  const added = JSON.stringify([mark])
  return sql`CASE WHEN ${hasNote(mark)} THEN ${sourceImportItem.notes} ELSE ${sourceImportItem.notes} || ${added}::jsonb END`
}

/**
 * An agent in Sim that came without its instructions, so that the person has to export it from
 * Glean. Not once Glean no longer has it, or they have worked on its file or said that they are done,
 * with this or with rebuilding it, which may come first while Glean does not have it.
 */
export const itemToExport = sql<boolean>`(${and(
  hasNote(NEEDS_INSTRUCTIONS),
  isNull(sourceImportItem.goneAt),
  itemFileUntouched,
  not(hasNote(GLEAN_STEP_DONE.export_agent)),
  not(hasNote(GLEAN_STEP_DONE.rebuild_agent))
)})`

/** An agent in Sim with what there is to rebuild it from, until the person says they are done. */
export const itemToRebuild = sql<boolean>`(${and(
  eq(sourceImportItem.kind, 'agent'),
  itemInSim,
  not(itemToExport),
  not(hasNote(GLEAN_STEP_DONE.rebuild_agent))
)})`

export function itemMatches(filter: GleanImportItemView): SQL | undefined {
  switch (filter) {
    case 'failed':
      return itemFailed
    case 'waiting':
      return itemWaiting
    case 'skipped':
      return eq(sourceImportItem.status, 'skipped')
    case 'kept_sim_edit':
      return itemKeptSimEdit
    case 'end_unsure':
    case 'messages_missing':
    case 'items_missing':
      return and(hasNote(filter), itemNotedInSim)
    case 'export_agent':
      return itemToExport
    case 'rebuild_agent':
      return itemToRebuild
  }
}
