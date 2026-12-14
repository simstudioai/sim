import { SPREADSHEET_METADATA_OUTPUT } from '@/tools/google_sheets/types'
import {
  a1ToGridRange,
  readSheetsBatchUpdate,
  SHEET_ID_PARAM,
  SHEETS_BATCH_UPDATE_REQUEST,
  SPREADSHEET_PARAMS,
  type SpreadsheetMetadata,
} from '@/tools/google_sheets/utils'
import type { ToolConfig, ToolResponse } from '@/tools/types'

type ValidationType = 'list' | 'checkbox' | 'clear'

export interface GoogleSheetsV2SetDataValidationParams {
  accessToken: string
  spreadsheetId: string
  sheetId: number
  range: string
  validationType: ValidationType
  listValues?: string[] | string
  strict?: boolean
  showDropdown?: boolean
  inputMessage?: string
}

export interface GoogleSheetsV2SetDataValidationResponse extends ToolResponse {
  output: {
    spreadsheetId: string
    sheetId: number
    validationType: string
    metadata: SpreadsheetMetadata
  }
}

/**
 * The list items: an array as given, a JSON array string parsed, or a comma-separated string
 * split. Each item is trimmed and blanks dropped.
 */
function listItems(values: string[] | string | undefined): string[] {
  const items = Array.isArray(values)
    ? values.map(String)
    : (parseJsonList(values) ?? (values ?? '').split(','))
  return items.map((item) => item.trim()).filter(Boolean)
}

/** A string holding a JSON array of strings or numbers, as its items; otherwise undefined. */
function parseJsonList(values: string | undefined): string[] | undefined {
  if (!values?.trim().startsWith('[')) return undefined
  try {
    const parsed: unknown = JSON.parse(values)
    if (
      Array.isArray(parsed) &&
      parsed.every((item) => typeof item === 'string' || typeof item === 'number')
    ) {
      return parsed.map(String)
    }
  } catch {}
  return undefined
}

/** The `DataValidationRule` for `params`, or undefined to clear validation from the range. */
function validationRule(params: GoogleSheetsV2SetDataValidationParams) {
  const options = {
    ...(params.strict !== undefined ? { strict: params.strict } : {}),
    ...(params.inputMessage?.trim() ? { inputMessage: params.inputMessage.trim() } : {}),
  }
  switch (params.validationType) {
    case 'clear':
      return undefined
    case 'checkbox':
      return { condition: { type: 'BOOLEAN' }, ...options }
    case 'list': {
      const items = listItems(params.listValues)
      if (items.length === 0) throw new Error('A dropdown list needs at least one value')
      return {
        condition: {
          type: 'ONE_OF_LIST',
          values: items.map((userEnteredValue) => ({ userEnteredValue })),
        },
        showCustomUi: params.showDropdown ?? true,
        ...options,
      }
    }
    default:
      throw new Error('Validation type must be list, checkbox or clear')
  }
}

export const setDataValidationV2Tool: ToolConfig<
  GoogleSheetsV2SetDataValidationParams,
  GoogleSheetsV2SetDataValidationResponse
> = {
  id: 'google_sheets_set_data_validation_v2',
  name: 'Set Data Validation V2',
  description:
    'Add a dropdown list or checkboxes to a range of cells, or clear the validation from it',
  version: '2.0.0',
  effect: 'write',

  oauth: {
    required: true,
    provider: 'google-sheets',
  },

  params: {
    ...SPREADSHEET_PARAMS,
    ...SHEET_ID_PARAM,
    range: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Cell range on the sheet in A1 notation without the sheet name (e.g. "C2:C100")',
    },
    validationType: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description:
        '"list" (dropdown of listValues), "checkbox" (TRUE/FALSE checkboxes), or "clear" (remove validation)',
    },
    listValues: {
      type: 'json',
      required: false,
      visibility: 'user-or-llm',
      description:
        'The dropdown options for a "list" validation, as an array (e.g. ["Open", "In progress", "Done"]) or comma-separated text. Formulas are not supported.',
    },
    strict: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Reject input that fails validation (true) or only show a warning (false)',
    },
    showDropdown: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Show a dropdown arrow on list cells (default true)',
    },
    inputMessage: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Help text shown when a user selects a validated cell',
    },
  },

  request: {
    ...SHEETS_BATCH_UPDATE_REQUEST,
    body: (params) => {
      if (!params.range?.trim()) throw new Error('Range is required')
      const rule = validationRule(params)
      return {
        requests: [
          {
            setDataValidation: {
              range: a1ToGridRange(params.sheetId, params.range),
              ...(rule ? { rule } : {}),
            },
          },
        ],
      }
    },
  },

  transformResponse: async (response: Response, params?: GoogleSheetsV2SetDataValidationParams) => {
    const { spreadsheetId, metadata } = await readSheetsBatchUpdate(response, params)
    return {
      success: true,
      output: {
        spreadsheetId,
        sheetId: params?.sheetId ?? 0,
        validationType: params?.validationType ?? '',
        metadata,
      },
    }
  },

  outputs: {
    spreadsheetId: { type: 'string', description: 'Google Sheets spreadsheet ID' },
    sheetId: { type: 'number', description: 'The numeric ID of the sheet' },
    validationType: { type: 'string', description: 'list, checkbox or clear' },
    metadata: SPREADSHEET_METADATA_OUTPUT,
  },
}
