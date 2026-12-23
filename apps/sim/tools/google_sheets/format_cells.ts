import { SPREADSHEET_METADATA_OUTPUT } from '@/tools/google_sheets/types'
import {
  a1ToGridRange,
  GRID_RANGE_PARAM,
  hexToColorStyle,
  readSheetsBatchUpdate,
  SHEET_ID_PARAM,
  SHEETS_BATCH_UPDATE_REQUEST,
  SPREADSHEET_PARAMS,
  type SpreadsheetMetadata,
} from '@/tools/google_sheets/utils'
import type { ToolConfig, ToolResponse } from '@/tools/types'

export interface GoogleSheetsV2FormatCellsParams {
  accessToken: string
  spreadsheetId: string
  sheetId: number
  range?: string
  bold?: boolean
  italic?: boolean
  strikethrough?: boolean
  underline?: boolean
  fontSize?: number
  fontFamily?: string
  textColor?: string
  backgroundColor?: string
  horizontalAlignment?: 'LEFT' | 'CENTER' | 'RIGHT'
  verticalAlignment?: 'TOP' | 'MIDDLE' | 'BOTTOM'
  wrapStrategy?: 'OVERFLOW_CELL' | 'CLIP' | 'WRAP'
  numberFormatType?: string
  numberFormatPattern?: string
}

export interface GoogleSheetsV2FormatCellsResponse extends ToolResponse {
  output: {
    spreadsheetId: string
    sheetId: number
    updatedFields: string[]
    metadata: SpreadsheetMetadata
  }
}

const NUMBER_FORMAT_TYPES = [
  'TEXT',
  'NUMBER',
  'PERCENT',
  'CURRENCY',
  'DATE',
  'TIME',
  'DATE_TIME',
  'SCIENTIFIC',
]

/** The `userEnteredFormat` to apply and its field mask, from the formatting params that are set. */
function cellFormatUpdate(params: GoogleSheetsV2FormatCellsParams): {
  format: Record<string, unknown>
  fields: string[]
} {
  const format: Record<string, unknown> = {}
  const textFormat: Record<string, unknown> = {}
  const fields: string[] = []
  const setText = (key: string, value: unknown) => {
    textFormat[key] = value
    fields.push(`userEnteredFormat.textFormat.${key}`)
  }
  const setFormat = (key: string, value: unknown) => {
    format[key] = value
    fields.push(`userEnteredFormat.${key}`)
  }

  if (params.bold !== undefined) setText('bold', params.bold)
  if (params.italic !== undefined) setText('italic', params.italic)
  if (params.strikethrough !== undefined) setText('strikethrough', params.strikethrough)
  if (params.underline !== undefined) setText('underline', params.underline)
  if (params.fontSize !== undefined) setText('fontSize', params.fontSize)
  if (params.fontFamily?.trim()) setText('fontFamily', params.fontFamily.trim())
  if (params.textColor?.trim()) setText('foregroundColorStyle', hexToColorStyle(params.textColor))
  if (Object.keys(textFormat).length > 0) format.textFormat = textFormat

  if (params.backgroundColor?.trim()) {
    setFormat('backgroundColorStyle', hexToColorStyle(params.backgroundColor))
  }
  if (params.horizontalAlignment) setFormat('horizontalAlignment', params.horizontalAlignment)
  if (params.verticalAlignment) setFormat('verticalAlignment', params.verticalAlignment)
  if (params.wrapStrategy) setFormat('wrapStrategy', params.wrapStrategy)

  const numberFormatType = params.numberFormatType?.trim().toUpperCase()
  if (numberFormatType) {
    if (!NUMBER_FORMAT_TYPES.includes(numberFormatType)) {
      throw new Error(`Number format type must be one of ${NUMBER_FORMAT_TYPES.join(', ')}`)
    }
    const pattern = params.numberFormatPattern?.trim()
    setFormat('numberFormat', { type: numberFormatType, ...(pattern ? { pattern } : {}) })
  } else if (params.numberFormatPattern?.trim()) {
    throw new Error('A number format pattern needs a number format type')
  }

  return { format, fields }
}

export const formatCellsV2Tool: ToolConfig<
  GoogleSheetsV2FormatCellsParams,
  GoogleSheetsV2FormatCellsResponse
> = {
  id: 'google_sheets_format_cells_v2',
  name: 'Format Cells V2',
  description:
    'Format a range of cells: bold, italic, font, text and background color, alignment, wrapping, and number format. Only the formatting you set is changed.',
  version: '2.0.0',
  effect: 'write',

  assistant: {
    version: 1,
    reviewFields: [
      { name: 'spreadsheetId', label: 'Spreadsheet', target: true },
      { name: 'sheetId', label: 'Sheet', target: true },
      { name: 'range', label: 'Range', target: true },
    ],
  },

  oauth: {
    required: true,
    provider: 'google-sheets',
  },

  params: {
    ...SPREADSHEET_PARAMS,
    ...SHEET_ID_PARAM,
    ...GRID_RANGE_PARAM,
    bold: { type: 'boolean', required: false, visibility: 'user-or-llm', description: 'Bold text' },
    italic: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Italic text',
    },
    strikethrough: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Strikethrough text',
    },
    underline: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Underlined text',
    },
    fontSize: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Font size in points',
    },
    fontFamily: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Font family (e.g. "Roboto")',
    },
    textColor: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Text color as a hex value (e.g. "#1A73E8")',
    },
    backgroundColor: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Cell background color as a hex value (e.g. "#FFF2CC")',
    },
    horizontalAlignment: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: '"LEFT", "CENTER" or "RIGHT"',
    },
    verticalAlignment: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: '"TOP", "MIDDLE" or "BOTTOM"',
    },
    wrapStrategy: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: '"OVERFLOW_CELL", "CLIP" or "WRAP"',
    },
    numberFormatType: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Number format: "TEXT", "NUMBER", "PERCENT", "CURRENCY", "DATE", "TIME", "DATE_TIME" or "SCIENTIFIC"',
    },
    numberFormatPattern: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Optional pattern for the number format (e.g. "#,##0.00", "yyyy-mm-dd"). Needs numberFormatType.',
    },
  },

  request: {
    ...SHEETS_BATCH_UPDATE_REQUEST,
    body: (params) => {
      const { format, fields } = cellFormatUpdate(params)
      if (fields.length === 0) throw new Error('Set at least one formatting option')
      return {
        requests: [
          {
            repeatCell: {
              range: a1ToGridRange(params.sheetId, params.range),
              cell: { userEnteredFormat: format },
              fields: fields.join(','),
            },
          },
        ],
      }
    },
  },

  transformResponse: async (response: Response, params?: GoogleSheetsV2FormatCellsParams) => {
    const { spreadsheetId, metadata } = await readSheetsBatchUpdate(response, params)
    return {
      success: true,
      output: {
        spreadsheetId,
        sheetId: params?.sheetId ?? 0,
        updatedFields: params ? cellFormatUpdate(params).fields : [],
        metadata,
      },
    }
  },

  outputs: {
    spreadsheetId: { type: 'string', description: 'Google Sheets spreadsheet ID' },
    sheetId: { type: 'number', description: 'The numeric ID of the formatted sheet' },
    updatedFields: {
      type: 'array',
      description: 'The cell format fields that were set',
      items: { type: 'string', description: 'Format field path' },
    },
    metadata: SPREADSHEET_METADATA_OUTPUT,
  },
}
