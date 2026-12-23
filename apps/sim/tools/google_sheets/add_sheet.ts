import { SPREADSHEET_METADATA_OUTPUT } from '@/tools/google_sheets/types'
import {
  readSheetsBatchUpdate,
  SHEETS_BATCH_UPDATE_REQUEST,
  SPREADSHEET_PARAMS,
  type SpreadsheetMetadata,
} from '@/tools/google_sheets/utils'
import type { ToolConfig, ToolResponse } from '@/tools/types'

export interface GoogleSheetsV2AddSheetParams {
  accessToken: string
  spreadsheetId: string
  title: string
  index?: number
  rowCount?: number
  columnCount?: number
}

export interface GoogleSheetsV2AddSheetResponse extends ToolResponse {
  output: {
    spreadsheetId: string
    sheetId: number | null
    title: string | null
    index: number | null
    rowCount: number | null
    columnCount: number | null
    metadata: SpreadsheetMetadata
  }
}

export const addSheetV2Tool: ToolConfig<
  GoogleSheetsV2AddSheetParams,
  GoogleSheetsV2AddSheetResponse
> = {
  id: 'google_sheets_add_sheet_v2',
  name: 'Add Sheet V2',
  description: 'Add a new sheet (tab) to a Google Sheets spreadsheet',
  version: '2.0.0',
  effect: 'write',

  assistant: {
    version: 1,
    reviewFields: [
      { name: 'spreadsheetId', label: 'Spreadsheet', target: true },
      { name: 'title', label: 'Sheet name', editable: true },
    ],
  },

  oauth: {
    required: true,
    provider: 'google-sheets',
  },

  params: {
    ...SPREADSHEET_PARAMS,
    title: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Name of the new sheet/tab. Must not match an existing sheet name.',
    },
    index: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: '0-based position of the new tab. Defaults to after the last tab.',
    },
    rowCount: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Number of rows in the new sheet (Google defaults to 1000)',
    },
    columnCount: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Number of columns in the new sheet (Google defaults to 26)',
    },
  },

  request: {
    ...SHEETS_BATCH_UPDATE_REQUEST,
    body: (params) => {
      const title = params.title?.trim()
      if (!title) throw new Error('Sheet title is required')
      const gridProperties = {
        ...(params.rowCount !== undefined ? { rowCount: params.rowCount } : {}),
        ...(params.columnCount !== undefined ? { columnCount: params.columnCount } : {}),
      }
      return {
        requests: [
          {
            addSheet: {
              properties: {
                title,
                ...(params.index !== undefined ? { index: params.index } : {}),
                ...(Object.keys(gridProperties).length > 0 ? { gridProperties } : {}),
              },
            },
          },
        ],
      }
    },
  },

  transformResponse: async (response: Response, params?: GoogleSheetsV2AddSheetParams) => {
    const { replies, spreadsheetId, metadata } = await readSheetsBatchUpdate(response, params)
    const properties = replies[0]?.addSheet?.properties ?? {}

    return {
      success: true,
      output: {
        spreadsheetId,
        sheetId: properties.sheetId ?? null,
        title: properties.title ?? null,
        index: properties.index ?? null,
        rowCount: properties.gridProperties?.rowCount ?? null,
        columnCount: properties.gridProperties?.columnCount ?? null,
        metadata,
      },
    }
  },

  outputs: {
    spreadsheetId: { type: 'string', description: 'Google Sheets spreadsheet ID' },
    sheetId: { type: 'number', description: 'Numeric ID of the new sheet', nullable: true },
    title: { type: 'string', description: 'Name of the new sheet', nullable: true },
    index: { type: 'number', description: '0-based position of the new tab', nullable: true },
    rowCount: { type: 'number', description: 'Rows in the new sheet', nullable: true },
    columnCount: { type: 'number', description: 'Columns in the new sheet', nullable: true },
    metadata: SPREADSHEET_METADATA_OUTPUT,
  },
}
