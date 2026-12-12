import { SPREADSHEET_METADATA_OUTPUT } from '@/tools/google_sheets/types'
import {
  a1ToGridRange,
  GRID_RANGE_PARAM,
  readSheetsBatchUpdate,
  SHEET_ID_PARAM,
  SHEETS_BATCH_UPDATE_REQUEST,
  SPREADSHEET_PARAMS,
  type SpreadsheetMetadata,
} from '@/tools/google_sheets/utils'
import type { ToolConfig, ToolResponse } from '@/tools/types'

export interface GoogleSheetsV2TrimWhitespaceParams {
  accessToken: string
  spreadsheetId: string
  sheetId: number
  range?: string
}

export interface GoogleSheetsV2TrimWhitespaceResponse extends ToolResponse {
  output: {
    spreadsheetId: string
    sheetId: number
    cellsChangedCount: number
    metadata: SpreadsheetMetadata
  }
}

export const trimWhitespaceV2Tool: ToolConfig<
  GoogleSheetsV2TrimWhitespaceParams,
  GoogleSheetsV2TrimWhitespaceResponse
> = {
  id: 'google_sheets_trim_whitespace_v2',
  name: 'Trim Whitespace V2',
  description:
    'Trim leading and trailing whitespace in every cell of a range and collapse runs of inner whitespace to one space',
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
  },

  request: {
    ...SHEETS_BATCH_UPDATE_REQUEST,
    body: (params) => {
      return {
        requests: [{ trimWhitespace: { range: a1ToGridRange(params.sheetId, params.range) } }],
      }
    },
  },

  transformResponse: async (response: Response, params?: GoogleSheetsV2TrimWhitespaceParams) => {
    const { replies, spreadsheetId, metadata } = await readSheetsBatchUpdate(response, params)
    return {
      success: true,
      output: {
        spreadsheetId,
        sheetId: params?.sheetId ?? 0,
        cellsChangedCount: replies[0]?.trimWhitespace?.cellsChangedCount ?? 0,
        metadata,
      },
    }
  },

  outputs: {
    spreadsheetId: { type: 'string', description: 'Google Sheets spreadsheet ID' },
    sheetId: { type: 'number', description: 'The numeric ID of the sheet' },
    cellsChangedCount: { type: 'number', description: 'Number of cells whose value changed' },
    metadata: SPREADSHEET_METADATA_OUTPUT,
  },
}
