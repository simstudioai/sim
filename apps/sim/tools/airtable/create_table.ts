import type { AirtableCreateTableParams, AirtableTableResponse } from '@/tools/airtable/types'
import {
  AIRTABLE_TABLE_PROPERTIES,
  airtableBaseTablesUrl,
  mapAirtableTable,
} from '@/tools/airtable/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import { parseJsonParam } from '@/tools/shared/json-param'
import type { ToolConfig } from '@/tools/types'

/**
 * Creates a table. The first field becomes the primary field, so its type must be one Airtable
 * allows as a primary field.
 *
 * @see https://airtable.com/developers/web/api/create-table
 */
export const airtableCreateTableTool: ToolConfig<AirtableCreateTableParams, AirtableTableResponse> =
  {
    id: 'airtable_create_table',
    name: 'Airtable Create Table',
    description: 'Create a table, with its fields, in an Airtable base',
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
      name: {
        type: 'string',
        required: true,
        visibility: 'user-or-llm',
        description: 'Name of the new table',
      },
      description: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description: 'Table description (up to 20,000 characters)',
      },
      fields: {
        type: 'json',
        required: true,
        visibility: 'user-or-llm',
        description:
          'Fields to create, each { "name", "type", "description"?, "options"? }. At least one; the first becomes the primary field. Example: [{ "name": "Name", "type": "singleLineText" }]',
      },
    },

    request: {
      url: (params) => airtableBaseTablesUrl(params.baseId),
      method: 'POST',
      headers: (params) => ({
        Authorization: `Bearer ${params.accessToken}`,
        'Content-Type': 'application/json',
      }),
      body: (params) => {
        const fields = parseJsonParam(params.fields, 'fields')
        if (!Array.isArray(fields) || fields.length === 0) {
          throw new Error('Airtable needs at least one field to create a table')
        }
        return {
          name: params.name,
          ...(params.description ? { description: params.description } : {}),
          fields,
        }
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
        description: 'The created table, with its fields and views',
        properties: AIRTABLE_TABLE_PROPERTIES,
      },
    },
  }
