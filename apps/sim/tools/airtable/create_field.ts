import type { AirtableCreateFieldParams, AirtableFieldResponse } from '@/tools/airtable/types'
import {
  AIRTABLE_FIELD_PROPERTIES,
  airtableSchemaTableUrl,
  mapAirtableField,
} from '@/tools/airtable/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import { readJsonObject } from '@/tools/shared/json-param'
import type { ToolConfig } from '@/tools/types'

/**
 * Adds a field to a table. Most field types need type-specific `options` (a number's
 * `precision`, a select's `choices`).
 *
 * @see https://airtable.com/developers/web/api/create-field
 */
export const airtableCreateFieldTool: ToolConfig<AirtableCreateFieldParams, AirtableFieldResponse> =
  {
    id: 'airtable_create_field',
    name: 'Airtable Create Field',
    description: 'Add a field (column) to an Airtable table',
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
        description: 'Table ID (starts with "tbl")',
      },
      name: {
        type: 'string',
        required: true,
        visibility: 'user-or-llm',
        description: 'Name of the new field, unique in the table (ignoring case)',
      },
      type: {
        type: 'string',
        required: true,
        visibility: 'user-or-llm',
        description:
          'Field type, e.g., singleLineText, number, checkbox, singleSelect, date, multipleRecordLinks, etc.',
      },
      description: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description: 'Field description (non-empty, up to 20,000 characters)',
      },
      options: {
        type: 'json',
        required: false,
        visibility: 'user-or-llm',
        description:
          'Type-specific options, required by most types. Examples: number { "precision": 0 }; singleSelect { "choices": [{ "name": "Done" }] }; checkbox { "color": "greenBright", "icon": "check" }',
      },
    },

    request: {
      url: (params) => `${airtableSchemaTableUrl(params)}/fields`,
      method: 'POST',
      headers: (params) => ({
        Authorization: `Bearer ${params.accessToken}`,
        'Content-Type': 'application/json',
      }),
      body: (params) => {
        const options = readJsonObject(
          params.options,
          'Airtable field options must be a JSON object'
        )
        return {
          name: params.name,
          type: params.type,
          ...(params.description ? { description: params.description } : {}),
          ...(options ? { options } : {}),
        }
      },
    },

    transformResponse: async (response) => {
      const data = await response.json()
      return {
        success: true,
        output: { field: mapAirtableField(data) },
      }
    },

    outputs: {
      field: {
        type: 'object',
        description: 'The created field',
        properties: AIRTABLE_FIELD_PROPERTIES,
      },
    },
  }
