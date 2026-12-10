import { SPREADSHEET_METADATA_OUTPUT } from '@/tools/google_sheets/types'
import {
  a1ToGridRange,
  readSheetsBatchUpdate,
  SHEETS_BATCH_UPDATE_REQUEST,
  SPREADSHEET_PARAMS,
  type SpreadsheetMetadata,
} from '@/tools/google_sheets/utils'
import type { ToolConfig, ToolResponse } from '@/tools/types'

export interface GoogleSheetsV2FindReplaceParams {
  accessToken: string
  spreadsheetId: string
  find: string
  replacement?: string
  sheetId?: number
  range?: string
  matchCase?: boolean
  matchEntireCell?: boolean
  searchByRegex?: boolean
  includeFormulas?: boolean
}

export interface GoogleSheetsV2FindReplaceResponse extends ToolResponse {
  output: {
    spreadsheetId: string
    occurrencesChanged: number
    valuesChanged: number
    formulasChanged: number
    rowsChanged: number
    sheetsChanged: number
    metadata: SpreadsheetMetadata
  }
}

/** The find/replace scope: a range or a whole sheet when a sheet is given, else every sheet. */
function findReplaceScope(params: GoogleSheetsV2FindReplaceParams) {
  const hasSheet = params.sheetId !== undefined && params.sheetId !== null
  if (!hasSheet) {
    if (params.range?.trim()) throw new Error('A range needs a sheet ID')
    return { allSheets: true }
  }
  if (params.range?.trim()) return { range: a1ToGridRange(params.sheetId as number, params.range) }
  return { sheetId: params.sheetId }
}

export const findReplaceV2Tool: ToolConfig<
  GoogleSheetsV2FindReplaceParams,
  GoogleSheetsV2FindReplaceResponse
> = {
  id: 'google_sheets_find_replace_v2',
  name: 'Find and Replace V2',
  description:
    'Find and replace text across a spreadsheet, one sheet, or a range. Returns how many cells and occurrences changed.',
  version: '2.0.0',
  effect: 'write',

  oauth: {
    required: true,
    provider: 'google-sheets',
  },

  params: {
    ...SPREADSHEET_PARAMS,
    find: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'The text (or regular expression, with searchByRegex) to find',
    },
    replacement: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'The replacement text. Empty removes the matches.',
    },
    sheetId: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Numeric ID of the sheet/tab to search. Leave empty to search every sheet. Use Get Spreadsheet to find sheet IDs.',
    },
    range: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Cell range on the chosen sheet in A1 notation without the sheet name (e.g. "A1:D10"). Needs sheetId.',
    },
    matchCase: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Whether the search is case sensitive',
    },
    matchEntireCell: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Whether the find text must match the whole cell value',
    },
    searchByRegex: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Treat the find text as a Java regular expression; the replacement may use capture groups such as $1',
    },
    includeFormulas: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Whether to also search and replace inside formulas',
    },
  },

  request: {
    ...SHEETS_BATCH_UPDATE_REQUEST,
    body: (params) => {
      if (!params.find) throw new Error('Find text is required')
      return {
        requests: [
          {
            findReplace: {
              find: params.find,
              replacement: params.replacement ?? '',
              ...(params.matchCase !== undefined ? { matchCase: params.matchCase } : {}),
              ...(params.matchEntireCell !== undefined
                ? { matchEntireCell: params.matchEntireCell }
                : {}),
              ...(params.searchByRegex !== undefined
                ? { searchByRegex: params.searchByRegex }
                : {}),
              ...(params.includeFormulas !== undefined
                ? { includeFormulas: params.includeFormulas }
                : {}),
              ...findReplaceScope(params),
            },
          },
        ],
      }
    },
  },

  transformResponse: async (response: Response, params?: GoogleSheetsV2FindReplaceParams) => {
    const { replies, spreadsheetId, metadata } = await readSheetsBatchUpdate(response, params)
    const reply = replies[0]?.findReplace ?? {}
    return {
      success: true,
      output: {
        spreadsheetId,
        occurrencesChanged: reply.occurrencesChanged ?? 0,
        valuesChanged: reply.valuesChanged ?? 0,
        formulasChanged: reply.formulasChanged ?? 0,
        rowsChanged: reply.rowsChanged ?? 0,
        sheetsChanged: reply.sheetsChanged ?? 0,
        metadata,
      },
    }
  },

  outputs: {
    spreadsheetId: { type: 'string', description: 'Google Sheets spreadsheet ID' },
    occurrencesChanged: { type: 'number', description: 'Number of occurrences replaced' },
    valuesChanged: { type: 'number', description: 'Number of non-formula cells changed' },
    formulasChanged: { type: 'number', description: 'Number of formula cells changed' },
    rowsChanged: { type: 'number', description: 'Number of rows changed' },
    sheetsChanged: { type: 'number', description: 'Number of sheets changed' },
    metadata: SPREADSHEET_METADATA_OUTPUT,
  },
}
