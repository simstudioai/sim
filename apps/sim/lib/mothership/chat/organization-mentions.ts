import { db } from '@sim/db'
import {
  copilotChats,
  folder,
  knowledgeBase,
  userTableDefinitions,
  workflow,
  workspaceFiles,
} from '@sim/db/schema'
import { mapWithConcurrency } from '@sim/utils/concurrency'
import { escapeLikePattern } from '@sim/utils/string'
import { and, asc, desc, eq, inArray, isNull, type SQL, sql } from 'drizzle-orm'
import type { AnyPgColumn, PgTable } from 'drizzle-orm/pg-core'
import { searchFilter } from '@/lib/api/list-query'
import { listedChats } from '@/lib/mothership/chat/listing'
import { workspaceOwnedFileCondition } from '@/lib/workspace-files/ownership-query'

/** How many matches the organization `@` menu gets per family. */
export const ORGANIZATION_MENTION_LIMIT = 20

/** At most this many of a search's family queries hold a database connection at once. */
const MENTION_SEARCH_CONCURRENCY = 3

/** The workspaces each family is searched in: the caller's, less those their group withholds it in. */
export interface OrganizationMentionScope {
  all: readonly string[]
  tables: readonly string[]
  files: readonly string[]
  knowledgeBases: readonly string[]
}

export interface OrganizationMentionRow {
  id: string
  name: string | null
  workspaceId: string
}

interface MentionFamily {
  table: PgTable
  id: AnyPgColumn
  name: AnyPgColumn
  workspaceId: AnyPgColumn
  updatedAt: AnyPgColumn
  /** Leaves out deleted rows, and anything else the family's own list leaves out. */
  listed: SQL | undefined
}

/**
 * Matches for `query` in one family, at most {@link ORGANIZATION_MENTION_LIMIT}: names that start
 * with it first, then the most recently changed. An empty query lists the most recent.
 */
async function searchFamily(
  family: MentionFamily,
  workspaceIds: readonly string[],
  query: string
): Promise<OrganizationMentionRow[]> {
  if (workspaceIds.length === 0) return []
  return db
    .select({
      id: sql<string>`${family.id}`,
      name: sql<string | null>`${family.name}`,
      workspaceId: sql<string>`${family.workspaceId}`,
    })
    .from(family.table)
    .where(
      and(
        inArray(family.workspaceId, [...workspaceIds]),
        family.listed,
        query ? searchFilter(family.name, query) : undefined
      )
    )
    .orderBy(
      ...(query ? [desc(sql`${family.name} ilike ${`${escapeLikePattern(query)}%`}`)] : []),
      desc(family.updatedAt),
      asc(family.id)
    )
    .limit(ORGANIZATION_MENTION_LIMIT)
}

function folderFamily(resourceType: 'workflow' | 'table' | 'knowledge_base' | 'file') {
  return {
    table: folder,
    id: folder.id,
    name: folder.name,
    workspaceId: folder.workspaceId,
    updatedAt: folder.updatedAt,
    listed: and(eq(folder.resourceType, resourceType), isNull(folder.deletedAt)),
  }
}

/**
 * The caller's matches in each family the `@` menu offers, one bounded statement per family,
 * {@link MENTION_SEARCH_CONCURRENCY} at a time, however many workspaces `scope` names. Reads only
 * names and owners.
 */
export async function searchOrganizationMentionRows(
  userId: string,
  scope: OrganizationMentionScope,
  query: string
) {
  const [
    workflows,
    workflowFolders,
    tables,
    tableFolders,
    files,
    fileFolders,
    knowledgeBases,
    knowledgeBaseFolders,
    tasks,
  ] = await mapWithConcurrency(
    [
      () =>
        searchFamily(
          {
            table: workflow,
            id: workflow.id,
            name: workflow.name,
            workspaceId: workflow.workspaceId,
            updatedAt: workflow.updatedAt,
            listed: isNull(workflow.archivedAt),
          },
          scope.all,
          query
        ),
      () => searchFamily(folderFamily('workflow'), scope.all, query),
      () =>
        searchFamily(
          {
            table: userTableDefinitions,
            id: userTableDefinitions.id,
            name: userTableDefinitions.name,
            workspaceId: userTableDefinitions.workspaceId,
            updatedAt: userTableDefinitions.updatedAt,
            listed: isNull(userTableDefinitions.archivedAt),
          },
          scope.tables,
          query
        ),
      () => searchFamily(folderFamily('table'), scope.tables, query),
      () =>
        searchFamily(
          {
            table: workspaceFiles,
            id: workspaceFiles.id,
            name: workspaceFiles.originalName,
            workspaceId: workspaceFiles.workspaceId,
            updatedAt: workspaceFiles.updatedAt,
            listed: and(isNull(workspaceFiles.deletedAt), workspaceOwnedFileCondition()),
          },
          scope.files,
          query
        ),
      () => searchFamily(folderFamily('file'), scope.files, query),
      () =>
        searchFamily(
          {
            table: knowledgeBase,
            id: knowledgeBase.id,
            name: knowledgeBase.name,
            workspaceId: knowledgeBase.workspaceId,
            updatedAt: knowledgeBase.updatedAt,
            listed: isNull(knowledgeBase.deletedAt),
          },
          scope.knowledgeBases,
          query
        ),
      () => searchFamily(folderFamily('knowledge_base'), scope.knowledgeBases, query),
      () =>
        searchFamily(
          {
            table: copilotChats,
            id: copilotChats.id,
            name: copilotChats.title,
            workspaceId: copilotChats.workspaceId,
            updatedAt: copilotChats.updatedAt,
            listed: and(
              eq(copilotChats.userId, userId),
              eq(copilotChats.type, 'mothership'),
              sql`${copilotChats.config}->'benchmark' IS NULL`,
              listedChats(),
              isNull(copilotChats.deletedAt)
            ),
          },
          scope.all,
          query
        ),
    ],
    MENTION_SEARCH_CONCURRENCY,
    (search) => search()
  )
  return {
    workflows,
    workflowFolders,
    tables,
    tableFolders,
    files,
    fileFolders,
    knowledgeBases,
    knowledgeBaseFolders,
    tasks,
  }
}
