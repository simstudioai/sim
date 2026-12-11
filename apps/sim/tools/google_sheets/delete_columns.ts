import { SPREADSHEET_METADATA_OUTPUT } from '@/tools/google_sheets/types'
import {
  readSheetsBatchUpdate,
  SHEET_ID_PARAM,
  SHEETS_BATCH_UPDATE_REQUEST,
  SPREADSHEET_PARAMS,
  type SpreadsheetMetadata,
} from '@/tools/google_sheets/utils'
import type { ToolConfig, ToolResponse } from '@/tools/types'

export interface GoogleSheetsV2DeleteColumnsParams {
  accessToken: string
  spreadsheetId: string
  sheetId: number
  startIndex: number
  endIndex: number
}

export interface GoogleSheetsV2DeleteColumnsResponse extends ToolResponse {
  output: {
    spreadsheetId: string
    sheetId: number
    startIndex: number
    endIndex: number
    metadata: SpreadsheetMetadata
  }
}

export const deleteColumnsV2Tool: ToolConfig<
  GoogleSheetsV2DeleteColumnsParams,
  GoogleSheetsV2DeleteColumnsResponse
> = {
  id: 'google_sheets_delete_columns_v2',
  name: 'Delete Columns V2',
  description: 'Delete columns from a sheet, shifting the columns to their right to the left',
  version: '2.0.0',
  effect: 'write',

  oauth: {
    required: true,
    provider: 'google-sheets',
  },

  params: {
    ...SPREADSHEET_PARAMS,
    ...SHEET_ID_PARAM,
    startIndex: {
      type: 'number',
      required: true,
      visibility: 'user-or-llm',
      description: 'The start column index (0-based, inclusive). Column A is 0.',
    },
    endIndex: {
      type: 'number',
      required: true,
      visibility: 'user-or-llm',
      description: 'The end column index (0-based, exclusive). 2 deletes through column B.',
    },
  },

  request: {
    ...SHEETS_BATCH_UPDATE_REQUEST,
    body: (params) => {
      if (params.endIndex <= params.startIndex) {
        throw new Error('End index must be greater than start index')
      }
      return {
        requests: [
          {
            deleteDimension: {
              range: {
                sheetId: params.sheetId,
                dimension: 'COLUMNS',
                startIndex: params.startIndex,
                endIndex: params.endIndex,
              },
            },
          },
        ],
      }
    },
  },

  transformResponse: async (response: Response, params?: GoogleSheetsV2DeleteColumnsParams) => {
    const { spreadsheetId, metadata } = await readSheetsBatchUpdate(response, params)
    return {
      success: true,
      output: {
        spreadsheetId,
        sheetId: params?.sheetId ?? 0,
        startIndex: params?.startIndex ?? 0,
        endIndex: params?.endIndex ?? 0,
        metadata,
      },
    }
  },

  outputs: {
    spreadsheetId: { type: 'string', description: 'Google Sheets spreadsheet ID' },
    sheetId: { type: 'number', description: 'The numeric ID of the sheet' },
    startIndex: { type: 'number', description: 'Start index of the deleted columns (inclusive)' },
    endIndex: { type: 'number', description: 'End index of the deleted columns (exclusive)' },
    metadata: SPREADSHEET_METADATA_OUTPUT,
  },
}
