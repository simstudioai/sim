import { SPREADSHEET_METADATA_OUTPUT } from '@/tools/google_sheets/types'
import {
  a1ToGridRange,
  columnLettersToIndex,
  GRID_RANGE_PARAM,
  readSheetsBatchUpdate,
  SHEET_ID_PARAM,
  SHEETS_BATCH_UPDATE_REQUEST,
  SPREADSHEET_PARAMS,
  type SpreadsheetMetadata,
} from '@/tools/google_sheets/utils'
import type { ToolConfig, ToolResponse } from '@/tools/types'

export interface GoogleSheetsV2SortRangeParams {
  accessToken: string
  spreadsheetId: string
  sheetId: number
  range?: string
  sortColumn: string
  sortOrder?: 'ASCENDING' | 'DESCENDING'
}

export interface GoogleSheetsV2SortRangeResponse extends ToolResponse {
  output: {
    spreadsheetId: string
    sheetId: number
    sortColumn: string
    sortOrder: string
    metadata: SpreadsheetMetadata
  }
}

export const sortRangeV2Tool: ToolConfig<
  GoogleSheetsV2SortRangeParams,
  GoogleSheetsV2SortRangeResponse
> = {
  id: 'google_sheets_sort_range_v2',
  name: 'Sort Range V2',
  description:
    'Sort the rows of a range by one column. Start the range below a header row so the header stays put.',
  version: '2.0.0',
  effect: 'write',

  oauth: {
    required: true,
    provider: 'google-sheets',
  },

  params: {
    ...SPREADSHEET_PARAMS,
    ...SHEET_ID_PARAM,
    ...GRID_RANGE_PARAM,
    sortColumn: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Column letter to sort by (e.g. "B")',
    },
    sortOrder: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: '"ASCENDING" (default) or "DESCENDING"',
    },
  },

  request: {
    ...SHEETS_BATCH_UPDATE_REQUEST,
    body: (params) => {
      const sortOrder = params.sortOrder || 'ASCENDING'
      if (sortOrder !== 'ASCENDING' && sortOrder !== 'DESCENDING') {
        throw new Error('Sort order must be ASCENDING or DESCENDING')
      }
      return {
        requests: [
          {
            sortRange: {
              range: a1ToGridRange(params.sheetId, params.range),
              sortSpecs: [
                { dimensionIndex: columnLettersToIndex(params.sortColumn ?? ''), sortOrder },
              ],
            },
          },
        ],
      }
    },
  },

  transformResponse: async (response: Response, params?: GoogleSheetsV2SortRangeParams) => {
    const { spreadsheetId, metadata } = await readSheetsBatchUpdate(response, params)
    return {
      success: true,
      output: {
        spreadsheetId,
        sheetId: params?.sheetId ?? 0,
        sortColumn: params?.sortColumn?.trim().toUpperCase() ?? '',
        sortOrder: params?.sortOrder || 'ASCENDING',
        metadata,
      },
    }
  },

  outputs: {
    spreadsheetId: { type: 'string', description: 'Google Sheets spreadsheet ID' },
    sheetId: { type: 'number', description: 'The numeric ID of the sorted sheet' },
    sortColumn: { type: 'string', description: 'Column the rows were sorted by' },
    sortOrder: { type: 'string', description: 'ASCENDING or DESCENDING' },
    metadata: SPREADSHEET_METADATA_OUTPUT,
  },
}
