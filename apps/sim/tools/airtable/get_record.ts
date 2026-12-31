import type { AirtableGetParams, AirtableGetResponse } from '@/tools/airtable/types'
import { airtableRecordUrl } from '@/tools/airtable/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig } from '@/tools/types'

export const airtableGetRecordTool: ToolConfig<AirtableGetParams, AirtableGetResponse> = {
  id: 'airtable_get_record',
  name: 'Airtable Get Record',
  description: 'Retrieve a single record from an Airtable table by its ID',
  version: '1.0.0',
  effect: 'read',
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
    recordId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Record ID to retrieve (starts with "rec", e.g., "recXXXXXXXXXXXXXX")',
    },
  },

  request: {
    url: airtableRecordUrl,
    method: 'GET',
    headers: (params) => ({
      Authorization: `Bearer ${params.accessToken}`,
      'Content-Type': 'application/json',
    }),
  },

  transformResponse: async (response) => {
    const data = await response.json()
    return {
      success: true,
      output: {
        record: data, // API returns the single record object
        metadata: {
          recordCount: 1,
        },
      },
    }
  },

  outputs: {
    record: {
      type: 'json',
      description: 'Retrieved Airtable record',
      properties: {
        id: { type: 'string', description: 'Record ID' },
        createdTime: { type: 'string', description: 'Record creation timestamp' },
        fields: { type: 'json', description: 'Record field values' },
      },
    },
    metadata: {
      type: 'json',
      description: 'Operation metadata',
      properties: {
        recordCount: { type: 'number', description: 'Number of records returned (always 1)' },
      },
    },
  },
}
