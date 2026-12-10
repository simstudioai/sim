import { SPREADSHEET_METADATA_OUTPUT } from '@/tools/google_sheets/types'
import {
  hexToColorStyle,
  readSheetsBatchUpdate,
  SHEET_ID_PARAM,
  SHEETS_BATCH_UPDATE_REQUEST,
  SPREADSHEET_PARAMS,
  type SpreadsheetMetadata,
} from '@/tools/google_sheets/utils'
import type { ToolConfig, ToolResponse } from '@/tools/types'

export interface GoogleSheetsV2UpdateSheetPropertiesParams {
  accessToken: string
  spreadsheetId: string
  sheetId: number
  title?: string
  index?: number
  frozenRowCount?: number
  frozenColumnCount?: number
  tabColor?: string
  hidden?: boolean
}

export interface GoogleSheetsV2UpdateSheetPropertiesResponse extends ToolResponse {
  output: {
    spreadsheetId: string
    sheetId: number
    updatedFields: string[]
    metadata: SpreadsheetMetadata
  }
}

/** The `SheetProperties` patch and its field mask, built from the properties that are set. */
function sheetPropertiesUpdate(params: GoogleSheetsV2UpdateSheetPropertiesParams): {
  properties: Record<string, unknown>
  fields: string[]
} {
  const properties: Record<string, unknown> = { sheetId: params.sheetId }
  const gridProperties: Record<string, number> = {}
  const fields: string[] = []
  const title = params.title?.trim()
  if (title) {
    properties.title = title
    fields.push('title')
  }
  if (params.index !== undefined) {
    properties.index = params.index
    fields.push('index')
  }
  if (params.frozenRowCount !== undefined) {
    gridProperties.frozenRowCount = params.frozenRowCount
    fields.push('gridProperties.frozenRowCount')
  }
  if (params.frozenColumnCount !== undefined) {
    gridProperties.frozenColumnCount = params.frozenColumnCount
    fields.push('gridProperties.frozenColumnCount')
  }
  if (Object.keys(gridProperties).length > 0) properties.gridProperties = gridProperties
  const tabColor = params.tabColor?.trim()
  if (tabColor) {
    properties.tabColorStyle = hexToColorStyle(tabColor)
    fields.push('tabColorStyle')
  }
  if (params.hidden !== undefined) {
    properties.hidden = params.hidden
    fields.push('hidden')
  }
  return { properties, fields }
}

export const updateSheetPropertiesV2Tool: ToolConfig<
  GoogleSheetsV2UpdateSheetPropertiesParams,
  GoogleSheetsV2UpdateSheetPropertiesResponse
> = {
  id: 'google_sheets_update_sheet_properties_v2',
  name: 'Update Sheet Properties V2',
  description:
    'Rename a sheet (tab), move it, freeze rows or columns, set its tab color, or hide it. Only the properties you set are changed.',
  version: '2.0.0',
  effect: 'write',

  oauth: {
    required: true,
    provider: 'google-sheets',
  },

  params: {
    ...SPREADSHEET_PARAMS,
    ...SHEET_ID_PARAM,
    title: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'New name for the sheet/tab',
    },
    index: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'New 0-based position of the tab',
    },
    frozenRowCount: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Number of rows to freeze at the top (0 unfreezes)',
    },
    frozenColumnCount: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Number of columns to freeze at the left (0 unfreezes)',
    },
    tabColor: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Tab color as a hex value (e.g. "#34A853")',
    },
    hidden: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Whether the sheet is hidden',
    },
  },

  request: {
    ...SHEETS_BATCH_UPDATE_REQUEST,
    body: (params) => {
      const { properties, fields } = sheetPropertiesUpdate(params)
      if (fields.length === 0) {
        throw new Error(
          'Set at least one property to update: title, index, frozen rows/columns, tab color or hidden'
        )
      }
      return {
        requests: [{ updateSheetProperties: { properties, fields: fields.join(',') } }],
      }
    },
  },

  transformResponse: async (
    response: Response,
    params?: GoogleSheetsV2UpdateSheetPropertiesParams
  ) => {
    const { spreadsheetId, metadata } = await readSheetsBatchUpdate(response, params)
    return {
      success: true,
      output: {
        spreadsheetId,
        sheetId: params?.sheetId ?? 0,
        updatedFields: params ? sheetPropertiesUpdate(params).fields : [],
        metadata,
      },
    }
  },

  outputs: {
    spreadsheetId: { type: 'string', description: 'Google Sheets spreadsheet ID' },
    sheetId: { type: 'number', description: 'The numeric ID of the updated sheet' },
    updatedFields: {
      type: 'array',
      description: 'The sheet properties that were changed (e.g. title, tabColorStyle)',
      items: { type: 'string', description: 'Property path' },
    },
    metadata: SPREADSHEET_METADATA_OUTPUT,
  },
}
