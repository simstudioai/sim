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

export interface GoogleSheetsV2DeleteDuplicatesParams {
  accessToken: string
  spreadsheetId: string
  sheetId: number
  range?: string
  comparisonColumns?: string
}

export interface GoogleSheetsV2DeleteDuplicatesResponse extends ToolResponse {
  output: {
    spreadsheetId: string
    sheetId: number
    duplicatesRemovedCount: number
    metadata: SpreadsheetMetadata
  }
}

export const deleteDuplicatesV2Tool: ToolConfig<
  GoogleSheetsV2DeleteDuplicatesParams,
  GoogleSheetsV2DeleteDuplicatesResponse
> = {
  id: 'google_sheets_delete_duplicates_v2',
  name: 'Remove Duplicates V2',
  description:
    'Remove duplicate rows from a range, keeping the first occurrence. Start the range below a header row so the header is never compared.',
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
    comparisonColumns: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Comma-separated column letters that decide whether rows are duplicates (e.g. "A,C"). Leave empty to compare every column.',
    },
  },

  request: {
    ...SHEETS_BATCH_UPDATE_REQUEST,
    body: (params) => {
      const sheetId = params.sheetId
      const comparisonColumns = (params.comparisonColumns ?? '')
        .split(',')
        .map((column) => column.trim())
        .filter(Boolean)
        .map((column) => {
          const index = columnLettersToIndex(column)
          return { sheetId, dimension: 'COLUMNS', startIndex: index, endIndex: index + 1 }
        })
      return {
        requests: [
          {
            deleteDuplicates: {
              range: a1ToGridRange(sheetId, params.range),
              ...(comparisonColumns.length > 0 ? { comparisonColumns } : {}),
            },
          },
        ],
      }
    },
  },

  transformResponse: async (response: Response, params?: GoogleSheetsV2DeleteDuplicatesParams) => {
    const { replies, spreadsheetId, metadata } = await readSheetsBatchUpdate(response, params)
    return {
      success: true,
      output: {
        spreadsheetId,
        sheetId: params?.sheetId ?? 0,
        duplicatesRemovedCount: replies[0]?.deleteDuplicates?.duplicatesRemovedCount ?? 0,
        metadata,
      },
    }
  },

  outputs: {
    spreadsheetId: { type: 'string', description: 'Google Sheets spreadsheet ID' },
    sheetId: { type: 'number', description: 'The numeric ID of the sheet' },
    duplicatesRemovedCount: { type: 'number', description: 'Number of duplicate rows removed' },
    metadata: SPREADSHEET_METADATA_OUTPUT,
  },
}
