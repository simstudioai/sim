import { getErrorMessage } from '@sim/utils/errors'
import { isPlainRecord, toRecord } from '@sim/utils/object'
import type { NotionDataSourceParams } from '@/tools/notion/types'
import type { ToolResponse } from '@/tools/types'

/**
 * Notion API version for calls that touch a database's rows or schema. From `2025-09-03` a
 * database holds one or more data sources, and rows, schema and queries belong to a data source;
 * on older versions a database with a second data source fails to read, query or take new rows,
 * and drops out of search. `2026-03-11` also removes `archived` from every response, which saved
 * workflows read, so these tools stay on the first version that reaches every data source.
 *
 * @see https://developers.notion.com/docs/upgrade-guide-2025-09-03
 */
const NOTION_DATA_SOURCE_API_VERSION = '2025-09-03'

const NOTION_API_BASE_URL = 'https://api.notion.com/v1'

/** Output key of the database read that runs before a database-scoped call; never surfaced. */
const DATABASE_LOOKUP_KEY = '__notionDatabase'

/** A database read that a tool's `postProcess` turns into the real call. */
export interface NotionDatabaseLookupResponse extends ToolResponse {
  output: { [DATABASE_LOOKUP_KEY]: unknown }
}

export const DATA_SOURCE_ID_PARAM = {
  type: 'string',
  required: false,
  visibility: 'user-or-llm',
  description:
    'ID of the data source to use when the database has more than one. Leave empty for a database with a single data source.',
} as const

export function notionDataSourceHeaders(params: { accessToken?: string }) {
  if (!params.accessToken) {
    throw new Error('Access token is required')
  }
  return {
    Authorization: `Bearer ${params.accessToken}`,
    'Notion-Version': NOTION_DATA_SOURCE_API_VERSION,
    'Content-Type': 'application/json',
  }
}

export function notionDatabaseUrl(databaseId: string): string {
  return `${NOTION_API_BASE_URL}/databases/${encodeURIComponent(databaseId.trim())}`
}

export function notionDataSourceUrl(dataSourceId: string, suffix = ''): string {
  return `${NOTION_API_BASE_URL}/data_sources/${encodeURIComponent(dataSourceId.trim())}${suffix}`
}

/**
 * Whether this is the call `runOnDataSource` makes once it has read the database, rather than the
 * caller's own call, which always reads the database first.
 */
export function isDataSourceCall<T extends { resolvedDataSourceId?: string }>(
  params: T | undefined
): params is T & { resolvedDataSourceId: string } {
  return Boolean(params?.resolvedDataSourceId)
}

export function databaseLookupResponse(database: unknown): NotionDatabaseLookupResponse {
  return { success: true, output: { [DATABASE_LOOKUP_KEY]: database } }
}

/**
 * The data source of `database` to run against: the `requested` one, which must belong to it, or
 * its only one. A database with several and none requested fails with the error naming each, so
 * a caller can pick one. Never guesses: a row added to the wrong data source is silent.
 */
function pickDataSourceId(database: unknown, requested: string | undefined): string {
  const references =
    isPlainRecord(database) && Array.isArray(database.data_sources) ? database.data_sources : []
  const dataSources = references.flatMap((reference) =>
    isPlainRecord(reference) && typeof reference.id === 'string'
      ? [{ id: reference.id, name: typeof reference.name === 'string' ? reference.name : '' }]
      : []
  )
  if (dataSources.length === 0) {
    throw new Error('Notion returned no data sources for this database')
  }
  const listed = dataSources.map(({ id, name }) => (name ? `"${name}" (${id})` : id)).join(', ')
  const wanted = requested?.trim()
  if (wanted) {
    const normalized = wanted.replaceAll('-', '').toLowerCase()
    const match = dataSources.find(({ id }) => id.replaceAll('-', '').toLowerCase() === normalized)
    if (match) return match.id
    throw new Error(
      `Data source ${wanted} is not in this Notion database. Its data sources: ${listed}`
    )
  }
  if (dataSources.length === 1) return dataSources[0].id
  throw new Error(
    `This Notion database has ${dataSources.length} data sources. Set the data source ID to one of: ${listed}`
  )
}

/**
 * `postProcess` for a tool whose first request reads the database: picks its data source and runs
 * the same tool again against it. `finish` rebuilds a successful output from the database and that
 * call's output, for a tool that reports fields of the database itself.
 */
export function runOnDataSource<R extends ToolResponse>(
  toolId: string,
  finish?: (database: unknown, output: Record<string, unknown>) => R['output']
) {
  return async (
    result: R,
    params: NotionDataSourceParams,
    executeTool: (toolId: string, params: Record<string, unknown>) => Promise<ToolResponse>
  ): Promise<R> => {
    if (isDataSourceCall(params)) return result
    try {
      const database = result.output[DATABASE_LOOKUP_KEY]
      const next = await executeTool(toolId, {
        ...params,
        resolvedDataSourceId: pickDataSourceId(database, params.dataSourceId),
      })
      if (!finish || !next.success) return next as R
      return { ...next, output: finish(database, next.output) } as R
    } catch (error) {
      return { ...result, success: false, output: {}, error: getErrorMessage(error) }
    }
  }
}

/**
 * A search result in the shape search returned before databases held data sources. From
 * `2025-09-03` search lists each data source instead of its database; this reports it as the
 * database (its id and parent), with the data source's own id as `data_source_id`. Other results
 * pass through.
 */
export function asDatabaseSearchResult(item: unknown): unknown {
  if (!isPlainRecord(item) || item.object !== 'data_source') return item
  const parent = toRecord(item.parent)
  if (typeof parent.database_id !== 'string') return item
  return {
    ...item,
    object: 'database',
    id: parent.database_id,
    data_source_id: item.id,
    parent: item.database_parent ?? item.parent,
  }
}
