import { SPREADSHEET_METADATA_OUTPUT } from '@/tools/google_sheets/types'
import {
  readSheetsBatchUpdate,
  SHEET_ID_PARAM,
  SHEETS_BATCH_UPDATE_REQUEST,
  SPREADSHEET_PARAMS,
  type SpreadsheetMetadata,
} from '@/tools/google_sheets/utils'
import type { ToolConfig, ToolResponse } from '@/tools/types'

export interface GoogleSheetsV2InsertDimensionParams {
  accessToken: string
  spreadsheetId: string
  sheetId: number
  dimension: 'ROWS' | 'COLUMNS'
  startIndex: number
  endIndex: number
  inheritFromBefore?: boolean
}

export interface GoogleSheetsV2InsertDimensionResponse extends ToolResponse {
  output: {
    spreadsheetId: string
    sheetId: number
    dimension: string
    startIndex: number
    endIndex: number
    metadata: SpreadsheetMetadata
  }
}

export const insertDimensionV2Tool: ToolConfig<
  GoogleSheetsV2InsertDimensionParams,
  GoogleSheetsV2InsertDimensionResponse
> = {
  id: 'google_sheets_insert_dimension_v2',
  name: 'Insert Rows or Columns V2',
  description:
    'Insert empty rows or columns into a sheet, shifting existing cells down or to the right',
  version: '2.0.0',
  effect: 'write',

  oauth: {
    required: true,
    provider: 'google-sheets',
  },

  params: {
    ...SPREADSHEET_PARAMS,
    ...SHEET_ID_PARAM,
    dimension: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'What to insert: "ROWS" or "COLUMNS"',
    },
    startIndex: {
      type: 'number',
      required: true,
      visibility: 'user-or-llm',
      description:
        '0-based index where the insertion starts (inclusive). Row 1 and column A are index 0.',
    },
    endIndex: {
      type: 'number',
      required: true,
      visibility: 'user-or-llm',
      description:
        '0-based index where the insertion ends (exclusive). endIndex - startIndex rows or columns are inserted.',
    },
    inheritFromBefore: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Copy formatting from the row/column before the insertion (true, needs startIndex > 0) or after it (false, default)',
    },
  },

  request: {
    ...SHEETS_BATCH_UPDATE_REQUEST,
    body: (params) => {
      if (params.dimension !== 'ROWS' && params.dimension !== 'COLUMNS') {
        throw new Error('Dimension must be ROWS or COLUMNS')
      }
      if (params.endIndex <= params.startIndex) {
        throw new Error('End index must be greater than start index')
      }
      return {
        requests: [
          {
            insertDimension: {
              range: {
                sheetId: params.sheetId,
                dimension: params.dimension,
                startIndex: params.startIndex,
                endIndex: params.endIndex,
              },
              inheritFromBefore: params.inheritFromBefore ?? false,
            },
          },
        ],
      }
    },
  },

  transformResponse: async (response: Response, params?: GoogleSheetsV2InsertDimensionParams) => {
    const { spreadsheetId, metadata } = await readSheetsBatchUpdate(response, params)
    return {
      success: true,
      output: {
        spreadsheetId,
        sheetId: params?.sheetId ?? 0,
        dimension: params?.dimension ?? '',
        startIndex: params?.startIndex ?? 0,
        endIndex: params?.endIndex ?? 0,
        metadata,
      },
    }
  },

  outputs: {
    spreadsheetId: { type: 'string', description: 'Google Sheets spreadsheet ID' },
    sheetId: { type: 'number', description: 'The numeric ID of the sheet' },
    dimension: { type: 'string', description: 'ROWS or COLUMNS' },
    startIndex: { type: 'number', description: 'Start index of the inserted range (inclusive)' },
    endIndex: { type: 'number', description: 'End index of the inserted range (exclusive)' },
    metadata: SPREADSHEET_METADATA_OUTPUT,
  },
}
