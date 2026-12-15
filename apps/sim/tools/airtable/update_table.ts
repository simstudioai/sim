import type { AirtableTableResponse, AirtableUpdateTableParams } from '@/tools/airtable/types'
import {
  AIRTABLE_TABLE_PROPERTIES,
  airtableSchemaTableUrl,
  mapAirtableTable,
} from '@/tools/airtable/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig } from '@/tools/types'

/**
 * Renames a table or changes its description.
 *
 * @see https://airtable.com/developers/web/api/update-table
 */
export const airtableUpdateTableTool: ToolConfig<AirtableUpdateTableParams, AirtableTableResponse> =
  {
    id: 'airtable_update_table',
    name: 'Airtable Update Table',
    description: 'Rename an Airtable table or change its description',
    version: '1.0.0',
    effect: 'write',
    errorExtractor: ErrorExtractorId.AIRTABLE_ERRORS,

    oauth: {
      required: true,
      provider: 'airtable',
      requiredScopes: ['schema.bases:write'],
    },

    params: {
      accessToken: {
        type: 'string',
        required: true,
        visibility: 'hidden',
        description: 'OAuth access token',
      },
      baseId: {
        type: 'string',
        required: true,
        visibility: 'user-or-llm',
        description: 'Airtable base ID (starts with "app", e.g., "appXXXXXXXXXXXXXX")',
      },
      tableId: {
        type: 'string',
        required: true,
        visibility: 'user-or-llm',
        description: 'Table ID (starts with "tbl") or table name',
      },
      name: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description: 'New table name',
      },
      description: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description: 'New table description (up to 20,000 characters); an empty string clears it',
      },
    },

    request: {
      url: (params) => airtableSchemaTableUrl(params),
      method: 'PATCH',
      headers: (params) => ({
        Authorization: `Bearer ${params.accessToken}`,
        'Content-Type': 'application/json',
      }),
      body: (params) => {
        const body: Record<string, unknown> = {}
        if (params.name) body.name = params.name
        if (typeof params.description === 'string') body.description = params.description
        if (Object.keys(body).length === 0) {
          throw new Error('Provide a new name or description to update the Airtable table')
        }
        return body
      },
    },

    transformResponse: async (response) => {
      const data = await response.json()
      return {
        success: true,
        output: { table: mapAirtableTable(data) },
      }
    },

    outputs: {
      table: {
        type: 'object',
        description: 'The updated table, with its fields and views',
        properties: AIRTABLE_TABLE_PROPERTIES,
      },
    },
  }
