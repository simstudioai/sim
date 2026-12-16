import type { AirtableListParams, AirtableListResponse, AirtableSort } from '@/tools/airtable/types'
import { airtablePageSize, airtableTableUrl } from '@/tools/airtable/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import { parseJsonParam } from '@/tools/shared/json-param'
import { readListEntries, splitList } from '@/tools/shared/list'
import type { ToolConfig } from '@/tools/types'

/**
 * The body of `POST /v0/{baseId}/{tableIdOrName}/listRecords`, which takes List Records' parameters
 * in the body instead of the query string. It is used for every call: a GET URL is capped at 16,000
 * characters, which a long formula or field list can pass, and the docs give no query-string
 * encoding for the array params (`fields`, `sort`, `recordMetadata`). `timeZone` and `userLocale`
 * go in the query string instead (see {@link listRecordsQuery}).
 *
 * @see https://airtable.com/developers/web/api/list-records
 */
function buildListRecordsBody(params: AirtableListParams): Record<string, unknown> {
  const body: Record<string, unknown> = {}
  if (params.maxRecords) body.maxRecords = Number(params.maxRecords)
  if (params.filterFormula) body.filterByFormula = params.filterFormula
  const pageSize = airtablePageSize(params.pageSize)
  if (pageSize !== undefined) body.pageSize = pageSize
  if (params.offset) body.offset = params.offset.trim()
  if (params.view) body.view = params.view.trim()

  const fields = splitList(
    readListEntries(params.fields, 'Airtable fields must be a JSON array or a comma-separated list')
  )
  if (fields.length > 0) body.fields = fields

  const sorts = parseJsonParam(params.sort, 'sort')
  if (sorts != null && !Array.isArray(sorts)) {
    throw new Error('Airtable sort must be an array of { "field", "direction" } objects')
  }
  if (sorts && sorts.length > 0) {
    body.sort = (sorts as AirtableSort[]).map((sort) => {
      const field = typeof sort?.field === 'string' ? sort.field.trim() : ''
      if (!field) throw new Error('Each Airtable sort entry needs a "field" (a field name or ID)')
      if (sort.direction == null) return { field }
      if (sort.direction !== 'asc' && sort.direction !== 'desc') {
        throw new Error(
          `Airtable sort direction must be "asc" or "desc" (received "${sort.direction}")`
        )
      }
      return { field, direction: sort.direction }
    })
  }

  if (params.cellFormat) {
    if (
      params.cellFormat === 'string' &&
      (!params.timeZone?.trim() || !params.userLocale?.trim())
    ) {
      throw new Error(
        'Airtable requires a time zone and a user locale when the cell format is "string"'
      )
    }
    body.cellFormat = params.cellFormat
  }
  if (params.returnFieldsByFieldId != null) {
    body.returnFieldsByFieldId = params.returnFieldsByFieldId
  }
  if (params.includeCommentCount) body.recordMetadata = ['commentCount']
  return body
}

/**
 * Airtable's official client (airtable.js) sends `timeZone` and `userLocale` as query params on the
 * POST listRecords request, because the server parses them separately from the body.
 */
function listRecordsQuery(params: AirtableListParams): string {
  const query = new URLSearchParams()
  if (params.timeZone?.trim()) query.append('timeZone', params.timeZone.trim())
  if (params.userLocale?.trim()) query.append('userLocale', params.userLocale.trim())
  const queryString = query.toString()
  return queryString ? `?${queryString}` : ''
}

export const airtableListRecordsTool: ToolConfig<AirtableListParams, AirtableListResponse> = {
  id: 'airtable_list_records',
  name: 'Airtable List Records',
  description: 'Read records from an Airtable table',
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
    maxRecords: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Maximum total number of records to return. Each request returns at most one page (pageSize, up to 100); use offset to fetch the next page',
    },
    filterFormula: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Formula to filter records (e.g., "({Field Name} = \'Value\')")',
    },
    pageSize: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Number of records per page (max 100, default 100)',
    },
    offset: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Pagination offset from a previous response, to fetch the next page of records. Offsets expire after a period of inactivity',
    },
    view: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'View name or ID. Only records in the view are returned, sorted in the view order unless sort is set',
    },
    fields: {
      type: 'json',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Field names or IDs to return, as an array or a comma-separated list; other fields are left out. Example: ["Name", "Status"]',
    },
    sort: {
      type: 'json',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Sort order, overriding the view\'s. Array of { "field": name or ID, "direction": "asc" (default) or "desc" }. Example: [{ "field": "Name", "direction": "desc" }]',
    },
    cellFormat: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Cell value format: "json" (default) or "string" (user-facing text; requires timeZone and userLocale)',
    },
    timeZone: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Time zone for formatting dates when cellFormat is "string" (e.g., "America/New_York")',
    },
    userLocale: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Locale for formatting dates when cellFormat is "string" (e.g., "en-us")',
    },
    returnFieldsByFieldId: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description:
        "When true, each record's fields are keyed by field ID instead of field name (default false)",
    },
    includeCommentCount: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'When true, each record includes commentCount, its number of comments',
    },
  },

  request: {
    url: (params) => `${airtableTableUrl(params)}/listRecords${listRecordsQuery(params)}`,
    method: 'POST',
    headers: (params) => ({
      Authorization: `Bearer ${params.accessToken}`,
      'Content-Type': 'application/json',
    }),
    body: buildListRecordsBody,
  },

  transformResponse: async (response) => {
    const data = await response.json()
    return {
      success: true,
      output: {
        records: data.records ?? [],
        metadata: {
          offset: data.offset ?? null,
          totalRecords: (data.records ?? []).length,
        },
      },
    }
  },

  outputs: {
    records: {
      type: 'array',
      description: 'Array of retrieved Airtable records',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Record ID' },
          createdTime: { type: 'string', description: 'Record creation timestamp' },
          fields: { type: 'json', description: 'Record field values' },
          commentCount: {
            type: 'number',
            description: 'Number of comments on the record (only when includeCommentCount is set)',
            optional: true,
          },
        },
      },
    },
    metadata: {
      type: 'json',
      description: 'Operation metadata including pagination offset and total records count',
      properties: {
        offset: { type: 'string', description: 'Pagination offset for next page' },
        totalRecords: { type: 'number', description: 'Number of records returned' },
      },
    },
  },
}
