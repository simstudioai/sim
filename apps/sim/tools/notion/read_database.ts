import { isPlainRecord, toRecord } from '@sim/utils/object'
import {
  DATA_SOURCE_ID_PARAM,
  databaseLookupResponse,
  hasDataSourceId,
  type NotionDatabaseLookupResponse,
  notionDatabaseUrl,
  notionDataSourceHeaders,
  notionDataSourceUrl,
  runOnDataSource,
} from '@/tools/notion/data-source'
import type { NotionDataSourceParams, NotionResponse } from '@/tools/notion/types'
import { DATABASE_OUTPUT_PROPERTIES } from '@/tools/notion/types'
import type { ToolConfig, ToolResponse } from '@/tools/types'

/**
 * What both versions report. The schema comes from the data source; the rest describes the
 * database, as it did before databases held data sources.
 */
interface DatabaseDescription {
  id: string
  title: string
  url: string
  created_time: string
  last_edited_time: string
  properties: Record<string, unknown>
}

function plainTitle(value: unknown): string {
  if (!Array.isArray(value)) return ''
  return value
    .map((part) =>
      isPlainRecord(part) && typeof part.plain_text === 'string' ? part.plain_text : ''
    )
    .join('')
}

/** `fields` (a database, or a data source standing in for one) over the `properties` schema. */
function describe(
  fields: Record<string, unknown>,
  id: unknown,
  properties: unknown
): DatabaseDescription {
  return {
    id: String(id ?? ''),
    title: plainTitle(fields.title) || 'Untitled Database',
    url: String(fields.url ?? ''),
    created_time: String(fields.created_time ?? ''),
    last_edited_time: String(fields.last_edited_time ?? ''),
    properties: toRecord(properties),
  }
}

/** From the data source alone, for a call that named its data source and skipped the database. */
function describeDataSource(dataSource: Record<string, unknown>): DatabaseDescription {
  return describe(
    dataSource,
    toRecord(dataSource.parent).database_id ?? dataSource.id,
    dataSource.properties
  )
}

/** The database's own fields over the schema its data source reported. */
function describeDatabase(database: unknown, properties: unknown): DatabaseDescription {
  const fields = toRecord(database)
  return describe(fields, fields.id, properties)
}

function v1Output(description: DatabaseDescription): NotionResponse['output'] {
  const propertyList = Object.entries(description.properties)
    .map(([name, prop]) => `  ${name}: ${isPlainRecord(prop) ? String(prop.type ?? '') : ''}`)
    .join('\n')

  const content = [
    `Database: ${description.title}`,
    '',
    'Properties:',
    propertyList,
    '',
    `Database ID: ${description.id}`,
    `URL: ${description.url}`,
    `Created: ${description.created_time ? new Date(description.created_time).toLocaleDateString() : 'Unknown'}`,
    `Last edited: ${description.last_edited_time ? new Date(description.last_edited_time).toLocaleDateString() : 'Unknown'}`,
  ].join('\n')

  return {
    content,
    metadata: {
      title: description.title,
      url: description.url,
      id: description.id,
      createdTime: description.created_time,
      lastEditedTime: description.last_edited_time,
      properties: description.properties,
    },
  }
}

const request: ToolConfig<NotionDataSourceParams>['request'] = {
  url: (params) =>
    hasDataSourceId(params)
      ? notionDataSourceUrl(params.dataSourceId)
      : notionDatabaseUrl(params.databaseId),
  method: 'GET',
  headers: notionDataSourceHeaders,
}

export const notionReadDatabaseTool: ToolConfig<
  NotionDataSourceParams,
  NotionResponse | NotionDatabaseLookupResponse
> = {
  id: 'notion_read_database',
  name: 'Read Notion Database',
  description: 'Read database information and structure from Notion',
  version: '1.0.0',
  effect: 'read',

  oauth: {
    required: true,
    provider: 'notion',
  },

  params: {
    accessToken: {
      type: 'string',
      required: true,
      visibility: 'hidden',
      description: 'Notion OAuth access token',
    },
    databaseId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'The UUID of the Notion database to read',
    },
    dataSourceId: DATA_SOURCE_ID_PARAM,
  },

  request,

  transformResponse: async (response: Response, params) => {
    const data = await response.json()
    if (!hasDataSourceId(params)) return databaseLookupResponse(data)
    return { success: true, output: v1Output(describeDataSource(data)) }
  },

  postProcess: runOnDataSource('notion_read_database', (database, output) =>
    v1Output(describeDatabase(database, toRecord(output.metadata).properties))
  ),

  outputs: {
    content: {
      type: 'string',
      description: 'Database information including title, properties schema, and metadata',
    },
    metadata: {
      type: 'object',
      description: 'Database metadata including title, ID, URL, timestamps, and properties schema',
      properties: {
        title: { type: 'string', description: 'Database title' },
        url: DATABASE_OUTPUT_PROPERTIES.url,
        id: DATABASE_OUTPUT_PROPERTIES.id,
        createdTime: DATABASE_OUTPUT_PROPERTIES.created_time,
        lastEditedTime: DATABASE_OUTPUT_PROPERTIES.last_edited_time,
        properties: DATABASE_OUTPUT_PROPERTIES.properties,
      },
    },
  },
}

interface NotionReadDatabaseV2Response extends ToolResponse {
  output: DatabaseDescription
}

export const notionReadDatabaseV2Tool: ToolConfig<
  NotionDataSourceParams,
  NotionReadDatabaseV2Response | NotionDatabaseLookupResponse
> = {
  id: 'notion_read_database_v2',
  name: 'Read Notion Database',
  description: 'Read database information and structure from Notion',
  version: '2.0.0',
  effect: 'read',
  oauth: notionReadDatabaseTool.oauth,
  params: notionReadDatabaseTool.params,
  request,

  transformResponse: async (response: Response, params) => {
    const data = await response.json()
    if (!hasDataSourceId(params)) return databaseLookupResponse(data)
    return { success: true, output: describeDataSource(data) }
  },

  postProcess: runOnDataSource('notion_read_database_v2', (database, output) =>
    describeDatabase(database, output.properties)
  ),

  outputs: {
    id: DATABASE_OUTPUT_PROPERTIES.id,
    title: { type: 'string', description: 'Database title' },
    url: DATABASE_OUTPUT_PROPERTIES.url,
    created_time: DATABASE_OUTPUT_PROPERTIES.created_time,
    last_edited_time: DATABASE_OUTPUT_PROPERTIES.last_edited_time,
    properties: DATABASE_OUTPUT_PROPERTIES.properties,
  },
}
