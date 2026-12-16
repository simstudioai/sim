import type { AirtableCreateParams, AirtableCreateResponse } from '@/tools/airtable/types'
import { airtableTableUrl, placeholderRecords } from '@/tools/airtable/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig } from '@/tools/types'

export const airtableCreateRecordsTool: ToolConfig<AirtableCreateParams, AirtableCreateResponse> = {
  id: 'airtable_create_records',
  name: 'Airtable Create Records',
  description: 'Write new records to an Airtable table',
  version: '1.0.0',
  effect: 'write',
  errorExtractor: ErrorExtractorId.AIRTABLE_ERRORS,

  oauth: {
    required: true,
    provider: 'airtable',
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
    records: {
      type: 'json',
      required: true,
      visibility: 'user-or-llm',
      description: 'Array of records to create, each with a `fields` object',
      // Example: [{ fields: { "Field 1": "Value1", "Field 2": "Value2" } }]
    },
    typecast: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'When true, Airtable automatically converts string values to the field type',
    },
  },

  request: {
    url: airtableTableUrl,
    method: 'POST',
    headers: (params) => ({
      Authorization: `Bearer ${params.accessToken}`,
      'Content-Type': 'application/json',
    }),
    body: (params) => ({
      records: params.records,
      ...(params.typecast != null ? { typecast: params.typecast } : {}),
    }),
  },

  /** A dry run's placeholder holds the records the call creates, their ids placeholders. */
  dryRunOutput: (params) => ({
    records: placeholderRecords(params.records),
    metadata: { recordCount: params.records.length },
  }),

  transformResponse: async (response) => {
    const data = await response.json()
    return {
      success: true,
      output: {
        records: data.records ?? [],
        metadata: {
          recordCount: (data.records ?? []).length,
        },
      },
    }
  },

  outputs: {
    records: {
      type: 'array',
      description: 'Array of created Airtable records',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Record ID' },
          createdTime: { type: 'string', description: 'Record creation timestamp' },
          fields: { type: 'json', description: 'Record field values' },
        },
      },
    },
    metadata: {
      type: 'json',
      description: 'Operation metadata',
      properties: {
        recordCount: { type: 'number', description: 'Number of records created' },
      },
    },
  },
}
