import {
  DATA_SOURCE_ID_PARAM,
  databaseLookupResponse,
  isDataSourceCall,
  type NotionDatabaseLookupResponse,
  notionDatabaseUrl,
  notionDataSourceHeaders,
  runOnDataSource,
} from '@/tools/notion/data-source'
import type { NotionAddDatabaseRowParams } from '@/tools/notion/types'
import { PAGE_OUTPUT_PROPERTIES } from '@/tools/notion/types'
import type { ToolConfig } from '@/tools/types'

interface NotionAddDatabaseRowResponse {
  success: boolean
  output: {
    id: string
    url: string
    title: string
    created_time: string
    last_edited_time: string
  }
}

export const notionAddDatabaseRowTool: ToolConfig<
  NotionAddDatabaseRowParams,
  NotionAddDatabaseRowResponse | NotionDatabaseLookupResponse
> = {
  id: 'notion_add_database_row',
  name: 'Add Notion Database Row',
  description: 'Add a new row to a Notion database with specified properties',
  version: '1.0.0',
  effect: 'write',
  readsWhen: (params) => !isDataSourceCall(params),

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
      description: 'ID of the database to add the row to',
    },
    dataSourceId: DATA_SOURCE_ID_PARAM,
    properties: {
      type: 'json',
      required: true,
      visibility: 'user-or-llm',
      description:
        'Row properties as JSON object matching the database schema (e.g., {"Name": {"title": [{"text": {"content": "Task 1"}}]}, "Status": {"select": {"name": "Done"}}})',
    },
  },

  request: {
    url: (params: NotionAddDatabaseRowParams) =>
      isDataSourceCall(params)
        ? 'https://api.notion.com/v1/pages'
        : notionDatabaseUrl(params.databaseId),
    method: (params: NotionAddDatabaseRowParams) => (isDataSourceCall(params) ? 'POST' : 'GET'),
    headers: notionDataSourceHeaders,
    body: (params: NotionAddDatabaseRowParams) => {
      if (!isDataSourceCall(params)) return undefined
      return {
        parent: {
          type: 'data_source_id',
          data_source_id: params.resolvedDataSourceId,
        },
        properties: params.properties,
      }
    },
  },

  transformResponse: async (response: Response, params) => {
    const data = await response.json()
    if (!isDataSourceCall(params)) return databaseLookupResponse(data)

    // Extract title from properties if available
    let rowTitle = 'Untitled'
    for (const [, value] of Object.entries(data.properties || {})) {
      const prop = value as any
      if (prop.type === 'title' && prop.title?.length > 0) {
        rowTitle = prop.title.map((t: any) => t.plain_text || '').join('')
        break
      }
    }

    return {
      success: true,
      output: {
        id: data.id,
        url: data.url,
        title: rowTitle,
        created_time: data.created_time,
        last_edited_time: data.last_edited_time,
      },
    }
  },

  postProcess: runOnDataSource('notion_add_database_row'),

  outputs: {
    id: PAGE_OUTPUT_PROPERTIES.id,
    url: PAGE_OUTPUT_PROPERTIES.url,
    title: { type: 'string', description: 'Row title' },
    created_time: PAGE_OUTPUT_PROPERTIES.created_time,
    last_edited_time: PAGE_OUTPUT_PROPERTIES.last_edited_time,
  },
}

export const notionAddDatabaseRowV2Tool: ToolConfig<
  NotionAddDatabaseRowParams,
  NotionAddDatabaseRowResponse | NotionDatabaseLookupResponse
> = {
  ...notionAddDatabaseRowTool,
  id: 'notion_add_database_row_v2',
  version: '2.0.0',
  postProcess: runOnDataSource('notion_add_database_row_v2'),
}
