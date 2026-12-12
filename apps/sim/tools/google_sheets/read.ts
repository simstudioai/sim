import { filterSheetRows } from '@/tools/google_sheets/filter'
import type {
  GoogleSheetsReadResponse,
  GoogleSheetsToolParams,
  GoogleSheetsV2ReadResponse,
  GoogleSheetsV2ToolParams,
} from '@/tools/google_sheets/types'
import {
  appendReadRenderParams,
  DEFAULT_READ_RANGE,
  MAY_BE_TRUNCATED_OUTPUT,
  READ_RENDER_PARAMS,
  reachesDefaultReadEdge,
} from '@/tools/google_sheets/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const readTool: ToolConfig<GoogleSheetsToolParams, GoogleSheetsReadResponse> = {
  id: 'google_sheets_read',
  name: 'Read from Google Sheets',
  description: 'Read data from a Google Sheets spreadsheet',
  version: '1.0',
  effect: 'read',

  oauth: {
    required: true,
    provider: 'google-sheets',
  },

  params: {
    accessToken: {
      type: 'string',
      required: true,
      visibility: 'hidden',
      description: 'The access token for the Google Sheets API',
    },
    spreadsheetId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description:
        'The ID of the spreadsheet (found in the URL: docs.google.com/spreadsheets/d/{SPREADSHEET_ID}/edit).',
    },
    range: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'The A1 notation range to read (e.g. "Sheet1!A1:D10", "A1:B5"). Defaults to the first sheet\'s A1:Z1000 if not specified; mayBeTruncated then says whether data reached its edge.',
    },
  },

  request: {
    url: (params) => {
      // Ensure spreadsheetId is valid
      const spreadsheetId = params.spreadsheetId?.trim()
      if (!spreadsheetId) {
        throw new Error('Spreadsheet ID is required')
      }

      // If no range is provided, default to the first sheet without hardcoding the title
      // Using A1 notation without a sheet name targets the first sheet (per Sheets API)
      // Keep a generous column/row bound to avoid huge payloads
      if (!params.range) {
        return `https://sheets.googleapis.com/v4/spreadsheets/${safeUrlPathSegment(spreadsheetId, 'spreadsheetId')}/values/${encodeURIComponent(DEFAULT_READ_RANGE)}`
      }

      // Otherwise, get values from the specified range
      return `https://sheets.googleapis.com/v4/spreadsheets/${safeUrlPathSegment(spreadsheetId, 'spreadsheetId')}/values/${encodeURIComponent(params.range)}`
    },
    method: 'GET',
    headers: (params) => {
      // Validate access token
      if (!params.accessToken) {
        throw new Error('Access token is required')
      }

      return {
        Authorization: `Bearer ${params.accessToken}`,
      }
    },
  },

  transformResponse: async (response: Response, params?: GoogleSheetsToolParams) => {
    const data = await response.json()

    // Extract spreadsheet ID from the URL (guard if url is missing)
    const urlParts = typeof response.url === 'string' ? response.url.split('/spreadsheets/') : []
    const spreadsheetId = urlParts[1]?.split('/')[0] || ''

    // Create a simple metadata object with just the ID and URL
    const metadata = {
      spreadsheetId,
      properties: {},
      spreadsheetUrl: `https://docs.google.com/spreadsheets/d/${spreadsheetId}`,
    }

    // Process the values response
    const result: GoogleSheetsReadResponse = {
      success: true,
      output: {
        data: {
          range: data.range || '',
          values: data.values || [],
        },
        metadata: {
          spreadsheetId: metadata.spreadsheetId,
          spreadsheetUrl: metadata.spreadsheetUrl,
        },
        ...(params?.range
          ? {}
          : { mayBeTruncated: reachesDefaultReadEdge(data.values ?? [], data.majorDimension) }),
      },
    }

    return result
  },

  outputs: {
    data: { type: 'json', description: 'Sheet data including range and cell values' },
    mayBeTruncated: MAY_BE_TRUNCATED_OUTPUT,
    metadata: {
      type: 'json',
      description: 'Spreadsheet metadata including ID and URL',
      properties: {
        spreadsheetId: { type: 'string', description: 'Google Sheets spreadsheet ID' },
        spreadsheetUrl: { type: 'string', description: 'Spreadsheet URL' },
      },
    },
  },
}

export const readV2Tool: ToolConfig<GoogleSheetsV2ToolParams, GoogleSheetsV2ReadResponse> = {
  id: 'google_sheets_read_v2',
  assistant: { version: 1 },
  name: 'Read from Google Sheets V2',
  description: 'Read data from a specific sheet in a Google Sheets spreadsheet',
  version: '2.0.0',
  effect: 'read',

  oauth: {
    required: true,
    provider: 'google-sheets',
  },

  params: {
    accessToken: {
      type: 'string',
      required: true,
      visibility: 'hidden',
      description: 'The access token for the Google Sheets API',
    },
    spreadsheetId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Google Sheets spreadsheet ID',
    },
    sheetName: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'The name of the sheet/tab to read from',
    },
    cellRange: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'The cell range to read (e.g. "A1:D10" or "A1:AD5000"). Defaults to "A1:Z1000" if not specified; mayBeTruncated then says whether data reached its edge.',
    },
    ...READ_RENDER_PARAMS,
    filterColumn: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Column name (from the header row) to filter on. Filtering is applied to the rows returned by the read range (the default is A1:Z1000), not the entire sheet. If not provided, no filtering is applied.',
    },
    filterValue: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Value to match against the filter column.',
    },
    filterMatchType: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'How to match the filter value. Text: "contains", "not_contains", "exact", "not_equals", "starts_with", "ends_with". Numeric/ordering: "gt", "gte", "lt", "lte" (numeric when both values are numbers, otherwise lexicographic). Defaults to "contains".',
    },
  },

  request: {
    url: (params) => {
      const spreadsheetId = params.spreadsheetId?.trim()
      if (!spreadsheetId) {
        throw new Error('Spreadsheet ID is required')
      }

      const sheetName = params.sheetName?.trim()
      if (!sheetName) {
        throw new Error('Sheet name is required')
      }

      if (
        params.majorDimension === 'COLUMNS' &&
        params.filterColumn?.trim() &&
        params.filterValue !== undefined &&
        params.filterValue !== ''
      ) {
        throw new Error(
          'Filtering requires majorDimension ROWS; remove majorDimension or the filter'
        )
      }

      const cellRange = params.cellRange?.trim() || DEFAULT_READ_RANGE
      const fullRange = `${sheetName}!${cellRange}`

      const url = new URL(
        `https://sheets.googleapis.com/v4/spreadsheets/${safeUrlPathSegment(spreadsheetId, 'spreadsheetId')}/values/${encodeURIComponent(fullRange)}`
      )
      appendReadRenderParams(url.searchParams, params)
      return url.toString()
    },
    method: 'GET',
    headers: (params) => {
      if (!params.accessToken) {
        throw new Error('Access token is required')
      }

      return {
        Authorization: `Bearer ${params.accessToken}`,
      }
    },
  },

  transformResponse: async (response: Response, params?: GoogleSheetsV2ToolParams) => {
    const data = await response.json()

    const urlParts = typeof response.url === 'string' ? response.url.split('/spreadsheets/') : []
    const spreadsheetId = urlParts[1]?.split('/')[0] || ''

    const metadata = {
      spreadsheetId,
      spreadsheetUrl: `https://docs.google.com/spreadsheets/d/${spreadsheetId}`,
    }

    const rawValues: unknown[][] = data.values ?? []

    const filterRequested =
      Boolean(params?.filterColumn) &&
      params?.filterValue !== undefined &&
      params?.filterValue !== ''

    const filterResult = filterSheetRows(rawValues, {
      filterColumn: params?.filterColumn,
      filterValue: params?.filterValue,
      filterMatchType: params?.filterMatchType,
    })

    return {
      success: true,
      output: {
        sheetName: params?.sheetName ?? '',
        range: data.range ?? '',
        values: filterResult.values,
        majorDimension: data.majorDimension ?? null,
        metadata: {
          spreadsheetId: metadata.spreadsheetId,
          spreadsheetUrl: metadata.spreadsheetUrl,
        },
        ...(filterRequested
          ? {
              filter: {
                applied: filterResult.applied,
                column: params?.filterColumn ?? '',
                matchType: params?.filterMatchType ?? 'contains',
                columnFound: filterResult.columnFound,
                matchedRows: filterResult.matchedRows,
                totalRows: filterResult.totalRows,
              },
            }
          : {}),
        ...(params?.cellRange?.trim()
          ? {}
          : { mayBeTruncated: reachesDefaultReadEdge(rawValues, data.majorDimension) }),
      },
    }
  },

  outputs: {
    sheetName: { type: 'string', description: 'Name of the sheet that was read' },
    mayBeTruncated: MAY_BE_TRUNCATED_OUTPUT,
    range: { type: 'string', description: 'The range of cells that was read' },
    values: { type: 'array', description: 'The cell values as a 2D array' },
    majorDimension: {
      type: 'string',
      description: 'Major dimension of the returned values (ROWS or COLUMNS)',
      optional: true,
      nullable: true,
    },
    metadata: {
      type: 'json',
      description: 'Spreadsheet metadata including ID and URL',
      properties: {
        spreadsheetId: { type: 'string', description: 'Google Sheets spreadsheet ID' },
        spreadsheetUrl: { type: 'string', description: 'Spreadsheet URL' },
      },
    },
  },
}
