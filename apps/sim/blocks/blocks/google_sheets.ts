import { isRecordLike } from '@sim/utils/object'
import { GoogleSheetsIcon } from '@/components/icons'
import { getScopesForService } from '@/lib/oauth/utils'
import type { BlockConfig, BlockMeta } from '@/blocks/types'
import { AuthMode, IntegrationType } from '@/blocks/types'
import {
  blockFieldOrToolArg,
  createVersionedToolSelector,
  failToolCallOnError,
  isToolCall,
  mapperOperation,
  parseOptionalBooleanInput,
  parseOptionalJsonInput,
  parseOptionalNumberInput,
  SERVICE_ACCOUNT_SUBBLOCKS,
  toolCallArg,
} from '@/blocks/utils'
import { getTrigger } from '@/triggers'

/**
 * Canonical basic/advanced pair for the spreadsheet, shared by the card
 * summaries below. Listing both members is what keeps the sentence working for
 * an advanced-mode user, who has only the manual id filled.
 */
const SPREADSHEET_FIELD = ['spreadsheetId', 'manualSpreadsheetId'] as const

/** Canonical basic/advanced pair for the sheet tab, on the v2 block only. */
const SHEET_FIELD = ['sheetName', 'manualSheetName'] as const

/** V2 operations that target one tab by its numeric ID (the `deleteSheetId` field). */
const SHEET_ID_OPERATIONS = [
  'delete_rows',
  'delete_sheet',
  'update_sheet_properties',
  'insert_dimension',
  'delete_columns',
  'find_replace',
  'sort_range',
  'format_cells',
  'delete_duplicates',
  'trim_whitespace',
  'set_data_validation',
]

/** Find and replace searches every sheet when no sheet ID is given. */
const REQUIRED_SHEET_ID_OPERATIONS = SHEET_ID_OPERATIONS.filter((op) => op !== 'find_replace')

/** V2 operations that take an A1 `range` on the chosen sheet. */
const GRID_RANGE_OPERATIONS = [
  'find_replace',
  'sort_range',
  'format_cells',
  'delete_duplicates',
  'trim_whitespace',
  'set_data_validation',
]

/** Text-style dropdowns of Format Cells; each keeps, sets or clears its style. */
const TEXT_STYLE_TOGGLES = [
  { id: 'bold', title: 'Bold' },
  { id: 'italic', title: 'Italic' },
  { id: 'underline', title: 'Underline' },
  { id: 'strikethrough', title: 'Strikethrough' },
] as const

/** V2 operations sent through `spreadsheets.batchUpdate` structure requests, mapped by {@link mapStructureParams}. */
const STRUCTURE_OPERATIONS = new Set([
  'add_sheet',
  ...SHEET_ID_OPERATIONS.filter((op) => op !== 'delete_rows' && op !== 'delete_sheet'),
])

/** A Keep/On/Off dropdown (or a tool call's boolean) as the boolean to send, or undefined to keep. */
function keepOrBoolean(value: unknown): boolean | undefined {
  return value === 'keep' ? undefined : parseOptionalBooleanInput(value)
}

/** A "Keep as is" dropdown value as undefined, any other value as given. */
function unlessKept(value: unknown): string | undefined {
  return value === 'keep' || value === '' || value === null || value === undefined
    ? undefined
    : String(value)
}

function optionalString(value: unknown): string | undefined {
  return value === undefined || value === null ? undefined : String(value)
}

/** A trimmed string, or undefined when blank. */
function optionalText(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined
  const text = String(value).trim()
  return text || undefined
}

function requiredIndex(value: unknown, label: string): number {
  const index = parseOptionalNumberInput(value, label, { integer: true, min: 0 })
  if (index === undefined) throw new Error(`${label} is required`)
  return index
}

/**
 * Tool params for the batchUpdate structure operations. `params` carries the block's fields
 * under the tool's param names (the sheet ID, title and index already resolved), so the canvas
 * and a tool call map the same way. A blank field maps to an explicit `undefined`: the executor
 * lays these params over the block's raw inputs, where `title` or `sheetId` can still hold a
 * value typed for another operation, and the tools send only the fields that are set.
 */
function mapStructureParams(
  operation: string,
  params: Record<string, unknown>
): Record<string, unknown> {
  const base = { spreadsheetId: params.spreadsheetId, oauthCredential: params.oauthCredential }
  const optionalNumber = (key: string, label: string) =>
    parseOptionalNumberInput(params[key], label, { integer: true, min: 0 })
  const toolParams = (fields: Record<string, unknown>) => ({ ...base, ...fields })

  switch (operation) {
    case 'add_sheet':
      return toolParams({
        title: optionalText(params.title),
        index: optionalNumber('index', 'Tab position'),
        rowCount: parseOptionalNumberInput(params.rowCount, 'Row count', { integer: true, min: 1 }),
        columnCount: parseOptionalNumberInput(params.columnCount, 'Column count', {
          integer: true,
          min: 1,
        }),
      })
    case 'update_sheet_properties':
      return toolParams({
        sheetId: requiredIndex(params.sheetId, 'Sheet ID'),
        title: optionalText(params.title),
        index: optionalNumber('index', 'Tab position'),
        frozenRowCount: optionalNumber('frozenRowCount', 'Frozen rows'),
        frozenColumnCount: optionalNumber('frozenColumnCount', 'Frozen columns'),
        tabColor: optionalText(params.tabColor),
        hidden: keepOrBoolean(params.hidden),
      })
    case 'insert_dimension':
      return toolParams({
        sheetId: requiredIndex(params.sheetId, 'Sheet ID'),
        dimension: unlessKept(params.dimension) ?? 'ROWS',
        startIndex: requiredIndex(params.startIndex, 'Start index'),
        endIndex: requiredIndex(params.endIndex, 'End index'),
        inheritFromBefore: parseOptionalBooleanInput(params.inheritFromBefore),
      })
    case 'delete_columns':
      return toolParams({
        sheetId: requiredIndex(params.sheetId, 'Sheet ID'),
        startIndex: requiredIndex(params.startIndex, 'Start index'),
        endIndex: requiredIndex(params.endIndex, 'End index'),
      })
    case 'find_replace':
      return toolParams({
        sheetId: optionalNumber('sheetId', 'Sheet ID'),
        range: optionalText(params.range),
        find: optionalString(params.find),
        replacement: optionalString(params.replacement),
        matchCase: parseOptionalBooleanInput(params.matchCase),
        matchEntireCell: parseOptionalBooleanInput(params.matchEntireCell),
        searchByRegex: parseOptionalBooleanInput(params.searchByRegex),
        includeFormulas: parseOptionalBooleanInput(params.includeFormulas),
      })
    case 'sort_range':
      return toolParams({
        sheetId: requiredIndex(params.sheetId, 'Sheet ID'),
        range: optionalText(params.range),
        sortColumn: optionalText(params.sortColumn),
        sortOrder: unlessKept(params.sortOrder),
      })
    case 'format_cells': {
      const numberFormatType = unlessKept(params.numberFormatType)
      return toolParams({
        sheetId: requiredIndex(params.sheetId, 'Sheet ID'),
        range: optionalText(params.range),
        ...Object.fromEntries(TEXT_STYLE_TOGGLES.map(({ id }) => [id, keepOrBoolean(params[id])])),
        fontSize: parseOptionalNumberInput(params.fontSize, 'Font size', { integer: true, min: 1 }),
        fontFamily: optionalText(params.fontFamily),
        textColor: optionalText(params.textColor),
        backgroundColor: optionalText(params.backgroundColor),
        horizontalAlignment: unlessKept(params.horizontalAlignment),
        verticalAlignment: unlessKept(params.verticalAlignment),
        wrapStrategy: unlessKept(params.wrapStrategy),
        numberFormatType,
        numberFormatPattern: numberFormatType && optionalText(params.numberFormatPattern),
      })
    }
    case 'delete_duplicates':
      return toolParams({
        sheetId: requiredIndex(params.sheetId, 'Sheet ID'),
        range: optionalText(params.range),
        comparisonColumns: optionalText(params.comparisonColumns),
      })
    case 'trim_whitespace':
      return toolParams({
        sheetId: requiredIndex(params.sheetId, 'Sheet ID'),
        range: optionalText(params.range),
      })
    case 'set_data_validation': {
      const validationType = unlessKept(params.validationType) ?? 'list'
      return toolParams({
        sheetId: requiredIndex(params.sheetId, 'Sheet ID'),
        range: optionalText(params.range),
        validationType,
        listValues: validationType === 'list' ? params.listValues : undefined,
        strict: validationType === 'clear' ? undefined : parseOptionalBooleanInput(params.strict),
        inputMessage: validationType === 'clear' ? undefined : optionalText(params.inputMessage),
      })
    }
    default:
      throw new Error(`Unhandled Google Sheets structure operation: ${operation}`)
  }
}

const KEEP_ON_OFF_OPTIONS = [
  { label: 'Keep as is', id: 'keep' },
  { label: 'On', id: 'true' },
  { label: 'Off', id: 'false' },
]

export const GoogleSheetsBlock: BlockConfig = {
  type: 'google_sheets',
  name: 'Google Sheets (Legacy)',
  description: 'Read, write, and update data',
  authMode: AuthMode.OAuth,
  hideFromToolbar: true,
  sunset: { status: 'legacy', replacedBy: 'google_sheets_v2' },
  longDescription: 'Read, write, append, and update data.',
  docsLink: 'https://docs.sim.ai/integrations/google_sheets',
  category: 'tools',
  integrationType: IntegrationType.Documents,
  bgColor: '#FFFFFF',
  icon: GoogleSheetsIcon,
  canvasPresentation: {
    defaultTitle: 'Google Sheets',
    sentences: {
      byOperation: {
        read: [
          { text: 'Read', field: 'range', core: true },
          { text: 'from', field: SPREADSHEET_FIELD, core: true },
        ],
        write: [
          { text: 'Write data to', field: 'range', after: 'in', core: true },
          { field: SPREADSHEET_FIELD, core: true },
        ],
        update: [
          { text: 'Update', field: 'range', core: true },
          { text: 'in', field: SPREADSHEET_FIELD, core: true },
        ],
        append: [
          { text: 'Append rows to', field: 'range', after: 'in', core: true },
          { field: SPREADSHEET_FIELD, core: true },
        ],
      },
    },
  },
  subBlocks: [
    {
      id: 'operation',
      title: 'Operation',
      type: 'dropdown',
      options: [
        { label: 'Read Data', id: 'read' },
        { label: 'Write Data', id: 'write' },
        { label: 'Update Data', id: 'update' },
        { label: 'Append Data', id: 'append' },
      ],
      value: () => 'read',
    },
    {
      id: 'credential',
      title: 'Google Account',
      type: 'oauth-input',
      canonicalParamId: 'oauthCredential',
      mode: 'basic',
      required: true,
      serviceId: 'google-sheets',
      requiredScopes: getScopesForService('google-sheets'),
      placeholder: 'Select Google account',
    },
    {
      id: 'manualCredential',
      title: 'Google Account',
      type: 'short-input',
      canonicalParamId: 'oauthCredential',
      mode: 'advanced',
      placeholder: 'Enter credential ID',
      required: true,
    },
    ...SERVICE_ACCOUNT_SUBBLOCKS,
    {
      id: 'spreadsheetId',
      title: 'Select Sheet',
      type: 'file-selector',
      canonicalParamId: 'spreadsheetId',
      serviceId: 'google-sheets',
      selectorKey: 'google.drive',
      requiredScopes: getScopesForService('google-sheets'),
      mimeType: 'application/vnd.google-apps.spreadsheet',
      placeholder: 'Select a spreadsheet',
      dependsOn: ['credential'],
      mode: 'basic',
    },
    {
      id: 'manualSpreadsheetId',
      title: 'Spreadsheet ID',
      type: 'short-input',
      canonicalParamId: 'spreadsheetId',
      placeholder: 'ID of the spreadsheet (from URL)',
      dependsOn: ['credential'],
      mode: 'advanced',
    },
    {
      id: 'range',
      title: 'Range',
      type: 'short-input',
      placeholder: 'Sheet name and cell range (e.g., Sheet1!A1:D10)',
      wandConfig: {
        enabled: true,
        prompt: `Generate a valid Google Sheets range based on the user's description.

### VALID FORMATS
1. Sheet name only (for appending to end): Sheet1
2. Full range (for reading/writing specific cells): Sheet1!A1:D10

### RANGE RULES
- Sheet names with spaces must be quoted: 'My Sheet'!A1:B10
- Column letters are uppercase: A, B, C, ... Z, AA, AB, etc.
- Row numbers start at 1 (not 0)
- Range format: SheetName!StartCell:EndCell (e.g., Sheet1!A2:C10)
- For a single column: Sheet1!A:A
- For a single row: Sheet1!1:1

### EXAMPLES
- "the first sheet" -> Sheet1
- "data sheet from A1 to E100" -> 'Data Sheet'!A1:E100
- "append to orders sheet" -> Orders
- "cells A1 through C50 on Sheet2" -> Sheet2!A1:C50
- "column A of inventory" -> Inventory!A:A
- "just the headers row" -> Sheet1!1:1

Return ONLY the range string - no explanations, no quotes around the entire output, no extra text.`,
        placeholder: 'Describe the range (e.g., "all data from Sheet1" or "A1 to D50")...',
      },
    },
    {
      id: 'values',
      title: 'Values',
      type: 'long-input',
      placeholder:
        'Enter values as JSON array of arrays (e.g., [["A1", "B1"], ["A2", "B2"]]) or an array of objects (e.g., [{"name":"John", "age":30}, {"name":"Jane", "age":25}])',
      condition: { field: 'operation', value: 'write' },
      required: true,
      wandConfig: {
        enabled: true,
        prompt: `Generate Google Sheets data as a JSON array based on the user's description.

Format options:
1. Array of arrays: [["Header1", "Header2"], ["Value1", "Value2"]]
2. Array of objects: [{"column1": "value1", "column2": "value2"}]

Examples:
- "sales data with product and revenue columns" -> [["Product", "Revenue"], ["Widget A", 1500], ["Widget B", 2300]]
- "list of employees with name and email" -> [{"name": "John Doe", "email": "john@example.com"}, {"name": "Jane Smith", "email": "jane@example.com"}]

Return ONLY the JSON array - no explanations, no markdown, no extra text.`,
        placeholder: 'Describe the data you want to write...',
        generationType: 'json-object',
      },
    },
    {
      id: 'valueInputOption',
      title: 'Value Input Option',
      type: 'dropdown',
      options: [
        { label: 'User Entered (Parse formulas)', id: 'USER_ENTERED' },
        { label: "Raw (Don't parse formulas)", id: 'RAW' },
      ],
      fillWhenShown: 'USER_ENTERED',
      condition: { field: 'operation', value: 'write' },
    },
    {
      id: 'values',
      title: 'Values',
      type: 'long-input',
      placeholder:
        'Enter values as JSON array of arrays (e.g., [["A1", "B1"], ["A2", "B2"]]) or an array of objects (e.g., [{"name":"John", "age":30}, {"name":"Jane", "age":25}])',
      condition: { field: 'operation', value: 'update' },
      required: true,
      wandConfig: {
        enabled: true,
        prompt: `Generate Google Sheets data as a JSON array based on the user's description.

Format options:
1. Array of arrays: [["Header1", "Header2"], ["Value1", "Value2"]]
2. Array of objects: [{"column1": "value1", "column2": "value2"}]

Examples:
- "update with new prices" -> [["Product", "Price"], ["Widget A", 29.99], ["Widget B", 49.99]]
- "quarterly targets" -> [{"Q1": 10000, "Q2": 12000, "Q3": 15000, "Q4": 18000}]

Return ONLY the JSON array - no explanations, no markdown, no extra text.`,
        placeholder: 'Describe the data you want to update...',
        generationType: 'json-object',
      },
    },
    {
      id: 'valueInputOption',
      title: 'Value Input Option',
      type: 'dropdown',
      options: [
        { label: 'User Entered (Parse formulas)', id: 'USER_ENTERED' },
        { label: "Raw (Don't parse formulas)", id: 'RAW' },
      ],
      fillWhenShown: 'USER_ENTERED',
      condition: { field: 'operation', value: 'update' },
    },
    {
      id: 'values',
      title: 'Values',
      type: 'long-input',
      placeholder:
        'Enter values as JSON array of arrays (e.g., [["A1", "B1"], ["A2", "B2"]]) or an array of objects (e.g., [{"name":"John", "age":30}, {"name":"Jane", "age":25}])',
      condition: { field: 'operation', value: 'append' },
      required: true,
      wandConfig: {
        enabled: true,
        prompt: `Generate Google Sheets data as a JSON array based on the user's description.

Format options:
1. Array of arrays: [["Value1", "Value2"], ["Value3", "Value4"]]
2. Array of objects: [{"column1": "value1", "column2": "value2"}]

Examples:
- "add new sales record" -> [["2024-01-15", "Widget Pro", 5, 249.99]]
- "append customer info" -> [{"name": "Acme Corp", "contact": "John Smith", "status": "Active"}]

Return ONLY the JSON array - no explanations, no markdown, no extra text.`,
        placeholder: 'Describe the data you want to append...',
        generationType: 'json-object',
      },
    },
    {
      id: 'valueInputOption',
      title: 'Value Input Option',
      type: 'dropdown',
      options: [
        { label: 'User Entered (Parse formulas)', id: 'USER_ENTERED' },
        { label: "Raw (Don't parse formulas)", id: 'RAW' },
      ],
      fillWhenShown: 'USER_ENTERED',
      condition: { field: 'operation', value: 'append' },
    },
    {
      id: 'insertDataOption',
      title: 'Insert Data Option',
      type: 'dropdown',
      options: [
        { label: 'Insert Rows (Add new rows)', id: 'INSERT_ROWS' },
        { label: 'Overwrite (Add to existing data)', id: 'OVERWRITE' },
      ],
      fillWhenShown: 'INSERT_ROWS',
      condition: { field: 'operation', value: 'append' },
    },
  ],
  tools: {
    access: [
      'google_sheets_read',
      'google_sheets_write',
      'google_sheets_update',
      'google_sheets_append',
    ],
    config: {
      tool: (params) => {
        switch (params.operation) {
          case 'read':
            return 'google_sheets_read'
          case 'write':
            return 'google_sheets_write'
          case 'update':
            return 'google_sheets_update'
          case 'append':
            return 'google_sheets_append'
          default:
            throw new Error(`Invalid Google Sheets operation: ${params.operation}`)
        }
      },
      params: (params) => {
        const { oauthCredential, values, spreadsheetId, ...rest } = params

        const parsedValues = parseOptionalJsonInput(values, 'Values')
        if (isRecordLike(parsedValues)) throw new Error('Values must be a JSON array')

        const effectiveSpreadsheetId = spreadsheetId ? String(spreadsheetId).trim() : ''

        if (!effectiveSpreadsheetId) {
          throw new Error('Spreadsheet ID is required.')
        }

        return {
          ...rest,
          spreadsheetId: effectiveSpreadsheetId,
          values: parsedValues,
          oauthCredential,
        }
      },
    },
  },
  inputs: {
    operation: { type: 'string', description: 'Operation to perform' },
    oauthCredential: { type: 'string', description: 'Google Sheets access token' },
    spreadsheetId: { type: 'string', description: 'Spreadsheet identifier (canonical param)' },
    range: { type: 'string', description: 'Cell range' },
    values: { type: 'string', description: 'Cell values data' },
    valueInputOption: { type: 'string', description: 'Value input option' },
    insertDataOption: { type: 'string', description: 'Data insertion option' },
  },
  outputs: {
    data: { type: 'json', description: 'Sheet data' },
    mayBeTruncated: {
      type: 'boolean',
      description:
        'Present when a read had no range: true when the data reaches the edge of the default A1:Z1000 range',
    },
    metadata: { type: 'json', description: 'Operation metadata' },
    updatedRange: { type: 'string', description: 'Updated range' },
    updatedRows: { type: 'number', description: 'Updated rows count' },
    updatedColumns: { type: 'number', description: 'Updated columns count' },
    updatedCells: { type: 'number', description: 'Updated cells count' },
    tableRange: { type: 'string', description: 'Table range' },
  },
}

export const GoogleSheetsV2Block: BlockConfig = {
  type: 'google_sheets_v2',
  name: 'Google Sheets',
  description: 'Read, write, and update data with sheet selection',
  authMode: AuthMode.OAuth,
  hideFromToolbar: false,
  longDescription:
    'Select a sheet to read, write, append, update, or clear cell values. Create spreadsheets, inspect their metadata, add, rename, copy and delete sheets, insert or delete rows and columns, find and replace, sort, format cells, remove duplicates, trim whitespace, add dropdowns, and run batch range operations.',
  docsLink: 'https://docs.sim.ai/integrations/google_sheets',
  category: 'tools',
  integrationType: IntegrationType.Documents,
  bgColor: '#FFFFFF',
  icon: GoogleSheetsIcon,
  canvasPresentation: {
    defaultTitle: 'Google Sheets',
    triggerSentences: {
      default: [
        'Run on a new row',
        { text: 'in', field: SHEET_FIELD, core: true },
        { text: 'of', field: SPREADSHEET_FIELD, core: true },
      ],
    },
    sentences: {
      byOperation: {
        read: [
          { text: 'Read', field: 'cellRange', core: true },
          { text: 'from', field: SHEET_FIELD },
          { text: 'in', field: SPREADSHEET_FIELD, core: true },
        ],
        write: [
          { text: 'Write data to', field: 'cellRange', core: true },
          { text: 'on', field: SHEET_FIELD },
          { text: 'in', field: SPREADSHEET_FIELD, core: true },
        ],
        update: [
          { text: 'Update', field: 'cellRange', core: true },
          { text: 'on', field: SHEET_FIELD },
          { text: 'in', field: SPREADSHEET_FIELD, core: true },
        ],
        append: [
          { text: 'Append rows to', field: SHEET_FIELD, core: true },
          { text: 'in', field: SPREADSHEET_FIELD, core: true },
        ],
        clear: [
          { text: 'Clear', field: 'cellRange', core: true },
          { text: 'on', field: SHEET_FIELD },
          { text: 'in', field: SPREADSHEET_FIELD, core: true },
        ],
        get_info: [{ text: 'Read metadata for', field: SPREADSHEET_FIELD, core: true }],
        create: [
          { text: 'Create spreadsheet', field: 'title', core: true },
          { text: 'with tabs', field: 'sheetTitles' },
        ],
        batch_get: [{ text: 'Read multiple ranges from', field: SPREADSHEET_FIELD, core: true }],
        batch_update: [{ text: 'Update multiple ranges in', field: SPREADSHEET_FIELD, core: true }],
        batch_clear: [{ text: 'Clear multiple ranges in', field: SPREADSHEET_FIELD, core: true }],
        copy_sheet: [
          { text: 'Copy sheet', field: 'sheetId', core: true },
          { text: 'from', field: SPREADSHEET_FIELD, core: true },
          { text: 'to', field: 'destinationSpreadsheetId', core: true },
        ],
        delete_rows: [
          { text: 'Delete rows from sheet', field: 'deleteSheetId', core: true },
          { text: 'in', field: SPREADSHEET_FIELD, core: true },
        ],
        delete_sheet: [
          { text: 'Delete sheet', field: 'deleteSheetId', core: true },
          { text: 'from', field: SPREADSHEET_FIELD, core: true },
        ],
        delete_spreadsheet: [{ text: 'Permanently delete', field: SPREADSHEET_FIELD, core: true }],
        add_sheet: [
          { text: 'Add sheet', field: 'sheetTitle', core: true },
          { text: 'to', field: SPREADSHEET_FIELD, core: true },
        ],
        update_sheet_properties: [
          { text: 'Update sheet', field: 'deleteSheetId', core: true },
          { text: 'in', field: SPREADSHEET_FIELD, core: true },
        ],
        insert_dimension: [
          { text: 'Insert', field: 'dimension', core: true },
          { text: 'into sheet', field: 'deleteSheetId', core: true },
          { text: 'in', field: SPREADSHEET_FIELD, core: true },
        ],
        delete_columns: [
          { text: 'Delete columns from sheet', field: 'deleteSheetId', core: true },
          { text: 'in', field: SPREADSHEET_FIELD, core: true },
        ],
        find_replace: [
          { text: 'Replace', field: 'find', core: true },
          { text: 'with', field: 'replacement' },
          { text: 'in', field: SPREADSHEET_FIELD, core: true },
        ],
        sort_range: [
          { text: 'Sort', field: 'range' },
          { text: 'by column', field: 'sortColumn', core: true },
          { text: 'in', field: SPREADSHEET_FIELD, core: true },
        ],
        format_cells: [
          { text: 'Format', field: 'range', core: true },
          { text: 'on sheet', field: 'deleteSheetId' },
          { text: 'in', field: SPREADSHEET_FIELD, core: true },
        ],
        delete_duplicates: [
          { text: 'Remove duplicates on sheet', field: 'deleteSheetId', core: true },
          { text: 'in range', field: 'range' },
          { text: 'of', field: SPREADSHEET_FIELD, core: true },
        ],
        trim_whitespace: [
          { text: 'Trim whitespace on sheet', field: 'deleteSheetId', core: true },
          { text: 'in range', field: 'range' },
          { text: 'of', field: SPREADSHEET_FIELD, core: true },
        ],
        set_data_validation: [
          { text: 'Set', field: 'validationType', core: true },
          { text: 'validation on', field: 'range', core: true },
          { text: 'in', field: SPREADSHEET_FIELD, core: true },
        ],
      },
    },
  },
  subBlocks: [
    {
      id: 'operation',
      title: 'Operation',
      type: 'dropdown',
      options: [
        { label: 'Read Data', id: 'read' },
        { label: 'Write Data', id: 'write' },
        { label: 'Update Data', id: 'update' },
        { label: 'Append Data', id: 'append' },
        { label: 'Clear Data', id: 'clear' },
        { label: 'Get Spreadsheet Info', id: 'get_info' },
        { label: 'Create Spreadsheet', id: 'create' },
        { label: 'Batch Read', id: 'batch_get' },
        { label: 'Batch Update', id: 'batch_update' },
        { label: 'Batch Clear', id: 'batch_clear' },
        { label: 'Copy Sheet', id: 'copy_sheet' },
        { label: 'Delete Rows', id: 'delete_rows' },
        { label: 'Delete Sheet', id: 'delete_sheet' },
        { label: 'Delete Spreadsheet', id: 'delete_spreadsheet' },
        { label: 'Add Sheet', id: 'add_sheet' },
        { label: 'Update Sheet Properties', id: 'update_sheet_properties' },
        { label: 'Insert Rows or Columns', id: 'insert_dimension' },
        { label: 'Delete Columns', id: 'delete_columns' },
        { label: 'Find and Replace', id: 'find_replace' },
        { label: 'Sort Range', id: 'sort_range' },
        { label: 'Format Cells', id: 'format_cells' },
        { label: 'Remove Duplicates', id: 'delete_duplicates' },
        { label: 'Trim Whitespace', id: 'trim_whitespace' },
        { label: 'Set Data Validation', id: 'set_data_validation' },
      ],
      value: () => 'read',
    },
    {
      id: 'credential',
      title: 'Google Account',
      type: 'oauth-input',
      canonicalParamId: 'oauthCredential',
      mode: 'basic',
      required: true,
      serviceId: 'google-sheets',
      requiredScopes: getScopesForService('google-sheets'),
      placeholder: 'Select Google account',
    },
    {
      id: 'manualCredential',
      title: 'Google Account',
      type: 'short-input',
      canonicalParamId: 'oauthCredential',
      mode: 'advanced',
      placeholder: 'Enter credential ID',
      required: true,
    },
    ...SERVICE_ACCOUNT_SUBBLOCKS,
    {
      id: 'spreadsheetId',
      title: 'Select Spreadsheet',
      type: 'file-selector',
      canonicalParamId: 'spreadsheetId',
      serviceId: 'google-sheets',
      selectorKey: 'google.drive',
      requiredScopes: getScopesForService('google-sheets'),
      mimeType: 'application/vnd.google-apps.spreadsheet',
      placeholder: 'Select a spreadsheet',
      dependsOn: ['credential'],
      mode: 'basic',
      condition: { field: 'operation', value: 'create', not: true },
    },
    {
      id: 'manualSpreadsheetId',
      title: 'Spreadsheet ID',
      type: 'short-input',
      canonicalParamId: 'spreadsheetId',
      placeholder: 'ID of the spreadsheet (from URL)',
      dependsOn: ['credential'],
      mode: 'advanced',
      condition: { field: 'operation', value: 'create', not: true },
    },
    {
      id: 'sheetName',
      title: 'Sheet (Tab)',
      type: 'sheet-selector',
      canonicalParamId: 'sheetName',
      serviceId: 'google-sheets',
      selectorKey: 'google.sheets',
      placeholder: 'Select a sheet',
      required: true,
      dependsOn: { all: ['credential'], any: ['spreadsheetId', 'manualSpreadsheetId'] },
      mode: 'basic',
      condition: { field: 'operation', value: ['read', 'write', 'update', 'append', 'clear'] },
    },
    {
      id: 'manualSheetName',
      title: 'Sheet Name',
      type: 'short-input',
      canonicalParamId: 'sheetName',
      placeholder: 'Name of the sheet/tab (e.g., Sheet1)',
      required: true,
      dependsOn: { all: ['credential'], any: ['spreadsheetId', 'manualSpreadsheetId'] },
      mode: 'advanced',
      condition: { field: 'operation', value: ['read', 'write', 'update', 'append', 'clear'] },
    },
    {
      id: 'cellRange',
      title: 'Cell Range',
      type: 'short-input',
      placeholder: 'Cell range (e.g., A1:D10). Defaults to A1 for write.',
      condition: { field: 'operation', value: ['read', 'write', 'update', 'clear'] },
      wandConfig: {
        enabled: true,
        prompt: `Generate a valid cell range based on the user's description.

### VALID FORMATS
- Single cell: A1
- Range: A1:D10
- Entire column: A:A
- Entire row: 1:1
- Multiple columns: A:D
- Multiple rows: 1:10

### RANGE RULES
- Column letters are uppercase: A, B, C, ... Z, AA, AB, etc.
- Row numbers start at 1 (not 0)

### EXAMPLES
- "first 100 rows" -> A1:Z100
- "cells A1 through C50" -> A1:C50
- "column A" -> A:A
- "just the headers row" -> 1:1
- "first cell" -> A1

Return ONLY the range string - no sheet name, no explanations, no quotes.`,
        placeholder: 'Describe the range (e.g., "first 50 rows" or "column A")...',
      },
    },
    {
      id: 'filterColumn',
      title: 'Filter Column',
      type: 'short-input',
      placeholder: 'Column header name to filter on (e.g., Email, Status)',
      condition: { field: 'operation', value: 'read' },
      mode: 'advanced',
    },
    {
      id: 'filterValue',
      title: 'Filter Value',
      type: 'short-input',
      placeholder: 'Value to match against',
      condition: { field: 'operation', value: 'read' },
      mode: 'advanced',
    },
    {
      id: 'filterMatchType',
      title: 'Match Type',
      type: 'dropdown',
      options: [
        { label: 'Contains', id: 'contains' },
        { label: 'Does Not Contain', id: 'not_contains' },
        { label: 'Exact Match', id: 'exact' },
        { label: 'Not Equal To', id: 'not_equals' },
        { label: 'Starts With', id: 'starts_with' },
        { label: 'Ends With', id: 'ends_with' },
        { label: 'Greater Than', id: 'gt' },
        { label: 'Greater Than or Equal', id: 'gte' },
        { label: 'Less Than', id: 'lt' },
        { label: 'Less Than or Equal', id: 'lte' },
      ],
      fillWhenShown: 'contains',
      condition: { field: 'operation', value: 'read' },
      mode: 'advanced',
    },
    {
      id: 'valueRenderOption',
      title: 'Value Render Option',
      type: 'dropdown',
      options: [
        { label: 'Formatted (as displayed)', id: 'FORMATTED_VALUE' },
        { label: 'Unformatted (raw values)', id: 'UNFORMATTED_VALUE' },
        { label: 'Formulas', id: 'FORMULA' },
      ],
      fillWhenShown: 'FORMATTED_VALUE',
      condition: { field: 'operation', value: ['read', 'batch_get'] },
      mode: 'advanced',
    },
    {
      id: 'dateTimeRenderOption',
      title: 'Date/Time Render Option',
      type: 'dropdown',
      options: [
        { label: 'Serial Number', id: 'SERIAL_NUMBER' },
        { label: 'Formatted String', id: 'FORMATTED_STRING' },
      ],
      fillWhenShown: 'SERIAL_NUMBER',
      condition: {
        field: 'operation',
        value: ['read', 'batch_get'],
        and: { field: 'valueRenderOption', value: ['UNFORMATTED_VALUE', 'FORMULA'] },
      },
      mode: 'advanced',
    },
    {
      id: 'majorDimension',
      title: 'Major Dimension',
      type: 'dropdown',
      options: [
        { label: 'Rows', id: 'ROWS' },
        { label: 'Columns', id: 'COLUMNS' },
      ],
      fillWhenShown: 'ROWS',
      condition: { field: 'operation', value: 'batch_get' },
      mode: 'advanced',
    },
    {
      id: 'values',
      title: 'Values',
      type: 'long-input',
      placeholder:
        'Enter values as JSON array of arrays (e.g., [["A1", "B1"], ["A2", "B2"]]) or an array of objects (e.g., [{"name":"John", "age":30}])',
      condition: { field: 'operation', value: 'write' },
      required: true,
      wandConfig: {
        enabled: true,
        prompt: `Generate Google Sheets data as a JSON array based on the user's description.

Format options:
1. Array of arrays: [["Header1", "Header2"], ["Value1", "Value2"]]
2. Array of objects: [{"column1": "value1", "column2": "value2"}]

Examples:
- "sales data with product and revenue columns" -> [["Product", "Revenue"], ["Widget A", 1500], ["Widget B", 2300]]
- "list of employees with name and email" -> [{"name": "John Doe", "email": "john@example.com"}, {"name": "Jane Smith", "email": "jane@example.com"}]

Return ONLY the JSON array - no explanations, no markdown, no extra text.`,
        placeholder: 'Describe the data you want to write...',
        generationType: 'json-object',
      },
    },
    {
      id: 'valueInputOption',
      title: 'Value Input Option',
      type: 'dropdown',
      options: [
        { label: 'User Entered (Parse formulas)', id: 'USER_ENTERED' },
        { label: "Raw (Don't parse formulas)", id: 'RAW' },
      ],
      fillWhenShown: 'USER_ENTERED',
      condition: { field: 'operation', value: ['write', 'update', 'batch_update'] },
    },
    {
      id: 'appendValueInputOption',
      title: 'Value Input Option',
      type: 'dropdown',
      options: [
        { label: 'User Entered (Parse formulas)', id: 'USER_ENTERED' },
        { label: "Raw (Don't parse formulas)", id: 'RAW' },
      ],
      fillWhenShown: 'USER_ENTERED',
      condition: { field: 'operation', value: 'append' },
    },
    {
      id: 'includeValuesInResponse',
      title: 'Return Updated Values',
      type: 'switch',
      condition: { field: 'operation', value: ['write', 'update', 'append', 'batch_update'] },
      mode: 'advanced',
    },
    {
      id: 'values',
      title: 'Values',
      type: 'long-input',
      placeholder:
        'Enter values as JSON array of arrays (e.g., [["A1", "B1"], ["A2", "B2"]]) or an array of objects',
      condition: { field: 'operation', value: 'update' },
      required: true,
      wandConfig: {
        enabled: true,
        prompt: `Generate Google Sheets data as a JSON array based on the user's description.

Format options:
1. Array of arrays: [["Header1", "Header2"], ["Value1", "Value2"]]
2. Array of objects: [{"column1": "value1", "column2": "value2"}]

Examples:
- "update with new prices" -> [["Product", "Price"], ["Widget A", 29.99], ["Widget B", 49.99]]
- "quarterly targets" -> [{"Q1": 10000, "Q2": 12000, "Q3": 15000, "Q4": 18000}]

Return ONLY the JSON array - no explanations, no markdown, no extra text.`,
        placeholder: 'Describe the data you want to update...',
        generationType: 'json-object',
      },
    },
    {
      id: 'values',
      title: 'Values',
      type: 'long-input',
      placeholder:
        'Enter values as JSON array of arrays (e.g., [["A1", "B1"], ["A2", "B2"]]) or an array of objects',
      condition: { field: 'operation', value: 'append' },
      required: true,
      wandConfig: {
        enabled: true,
        prompt: `Generate Google Sheets data as a JSON array based on the user's description.

Format options:
1. Array of arrays: [["Value1", "Value2"], ["Value3", "Value4"]]
2. Array of objects: [{"column1": "value1", "column2": "value2"}]

Examples:
- "add new sales record" -> [["2024-01-15", "Widget Pro", 5, 249.99]]
- "append customer info" -> [{"name": "Acme Corp", "contact": "John Smith", "status": "Active"}]

Return ONLY the JSON array - no explanations, no markdown, no extra text.`,
        placeholder: 'Describe the data you want to append...',
        generationType: 'json-object',
      },
    },
    {
      id: 'insertDataOption',
      title: 'Insert Data Option',
      type: 'dropdown',
      options: [
        { label: 'Insert Rows (Add new rows)', id: 'INSERT_ROWS' },
        { label: 'Overwrite (Add to existing data)', id: 'OVERWRITE' },
      ],
      fillWhenShown: 'INSERT_ROWS',
      condition: { field: 'operation', value: 'append' },
    },
    {
      id: 'title',
      title: 'Spreadsheet Title',
      type: 'short-input',
      placeholder: 'Title for the new spreadsheet',
      condition: { field: 'operation', value: 'create' },
      required: true,
    },
    {
      id: 'sheetTitles',
      title: 'Sheet Names',
      type: 'short-input',
      placeholder: 'Comma-separated sheet names (e.g., Sheet1, Data, Summary)',
      condition: { field: 'operation', value: 'create' },
    },
    {
      id: 'ranges',
      title: 'Ranges',
      type: 'long-input',
      placeholder:
        'JSON array of ranges to read (e.g., ["Sheet1!A1:D10", "Sheet2!A1:B5"]). Include sheet name in each range.',
      condition: { field: 'operation', value: 'batch_get' },
      required: true,
      wandConfig: {
        enabled: true,
        prompt: `Generate a JSON array of Google Sheets ranges based on the user's description.

### FORMAT
Return a JSON array of range strings. Each range must include the sheet name.
Format: ["SheetName!CellRange", "SheetName!CellRange", ...]

### RANGE RULES
- Always include sheet name: Sheet1!A1:D10 (not just A1:D10)
- Sheet names with spaces must be quoted: 'My Sheet'!A1:B10
- Column letters are uppercase: A, B, C, ... Z, AA, AB
- Row numbers start at 1
- For entire column: Sheet1!A:A
- For entire row: Sheet1!1:1

### EXAMPLES
- "all data from Sales and the summary from Reports" -> ["Sales!A1:Z1000", "Reports!A1:D20"]
- "first 100 rows from Sheet1 and Sheet2" -> ["Sheet1!A1:Z100", "Sheet2!A1:Z100"]
- "headers from all three sheets" -> ["Sheet1!1:1", "Sheet2!1:1", "Sheet3!1:1"]
- "column A from Products and Orders" -> ["Products!A:A", "Orders!A:A"]

Return ONLY the JSON array - no explanations, no markdown, no extra text.`,
        placeholder:
          'Describe the ranges you want to read (e.g., "all data from Sales and summary from Reports")...',
        generationType: 'json-object',
      },
    },
    {
      id: 'batchData',
      title: 'Data',
      type: 'long-input',
      placeholder:
        'JSON array of {range, values} objects (e.g., [{"range": "Sheet1!A1:B2", "values": [["A","B"],["C","D"]]}])',
      condition: { field: 'operation', value: 'batch_update' },
      required: true,
      wandConfig: {
        enabled: true,
        prompt: `Generate a JSON array of data updates for Google Sheets based on the user's description.

### FORMAT
Return a JSON array where each item has:
- "range": The target range including sheet name (e.g., "Sheet1!A1:B2")
- "values": A 2D array of values to write

Format: [{"range": "SheetName!CellRange", "values": [[row1], [row2], ...]}, ...]

### RANGE RULES
- Always include sheet name: Sheet1!A1:D10
- Sheet names with spaces must be quoted: 'My Sheet'!A1:B10
- The range size should match the values array dimensions

### EXAMPLES
- "set headers to Name, Email, Phone in Sheet1 and Status, Date in Sheet2" ->
  [{"range": "Sheet1!A1:C1", "values": [["Name", "Email", "Phone"]]}, {"range": "Sheet2!A1:B1", "values": [["Status", "Date"]]}]

- "add totals row in A10 of Sales with formula" ->
  [{"range": "Sales!A10:B10", "values": [["Total", "=SUM(B1:B9)"]]}]

- "update the first three rows of data in Products" ->
  [{"range": "Products!A2:C4", "values": [["Widget", 10, 29.99], ["Gadget", 5, 49.99], ["Tool", 20, 9.99]]}]

Return ONLY the JSON array - no explanations, no markdown, no extra text.`,
        placeholder:
          'Describe the updates (e.g., "set headers in Sheet1 and add totals in Sheet2")...',
        generationType: 'json-object',
      },
    },
    {
      id: 'ranges',
      title: 'Ranges to Clear',
      type: 'long-input',
      placeholder:
        'JSON array of ranges to clear (e.g., ["Sheet1!A1:D10", "Sheet2!A1:B5"]). Include sheet name in each range.',
      condition: { field: 'operation', value: 'batch_clear' },
      required: true,
      wandConfig: {
        enabled: true,
        prompt: `Generate a JSON array of Google Sheets ranges to clear based on the user's description.

### FORMAT
Return a JSON array of range strings. Each range must include the sheet name.
Format: ["SheetName!CellRange", "SheetName!CellRange", ...]

### RANGE RULES
- Always include sheet name: Sheet1!A1:D10 (not just A1:D10)
- Sheet names with spaces must be quoted: 'My Sheet'!A1:B10
- Column letters are uppercase: A, B, C, ... Z, AA, AB
- Row numbers start at 1
- For entire column: Sheet1!A:A
- For entire row: Sheet1!1:1
- For entire sheet: Sheet1!A:ZZ (or use large range)

### EXAMPLES
- "clear all data from Sales and Reports" -> ["Sales!A1:ZZ10000", "Reports!A1:ZZ10000"]
- "clear rows 2-100 from Sheet1 and Sheet2, keep headers" -> ["Sheet1!A2:ZZ100", "Sheet2!A2:ZZ100"]
- "clear column A from Products and Orders" -> ["Products!A:A", "Orders!A:A"]
- "clear the summary section in Reports" -> ["Reports!A1:D20"]

Return ONLY the JSON array - no explanations, no markdown, no extra text.`,
        placeholder:
          'Describe the ranges to clear (e.g., "clear all data from Sales and Reports, keep headers")...',
        generationType: 'json-object',
      },
    },
    {
      id: 'sheetId',
      title: 'Sheet ID',
      type: 'short-input',
      placeholder: 'Numeric ID of the sheet to copy (use Get Spreadsheet Info to find IDs)',
      condition: { field: 'operation', value: 'copy_sheet' },
      required: true,
    },
    {
      id: 'destinationSpreadsheetId',
      title: 'Destination Spreadsheet ID',
      type: 'short-input',
      placeholder: 'ID of the spreadsheet to copy to',
      condition: { field: 'operation', value: 'copy_sheet' },
      required: true,
    },
    {
      id: 'deleteSheetId',
      title: 'Sheet ID',
      type: 'short-input',
      placeholder: 'Numeric ID of the sheet/tab (use Get Spreadsheet Info to find IDs)',
      condition: { field: 'operation', value: SHEET_ID_OPERATIONS },
      required: { field: 'operation', value: REQUIRED_SHEET_ID_OPERATIONS },
    },
    {
      id: 'dimension',
      title: 'Insert',
      type: 'dropdown',
      options: [
        { label: 'Rows', id: 'ROWS' },
        { label: 'Columns', id: 'COLUMNS' },
      ],
      value: () => 'ROWS',
      condition: { field: 'operation', value: 'insert_dimension' },
    },
    {
      id: 'startIndex',
      title: 'Start Index',
      type: 'short-input',
      placeholder: '0-based, inclusive (0 is the first row, or column A)',
      condition: {
        field: 'operation',
        value: ['delete_rows', 'insert_dimension', 'delete_columns'],
      },
      required: true,
    },
    {
      id: 'endIndex',
      title: 'End Index',
      type: 'short-input',
      placeholder: '0-based, exclusive (e.g., 5 to cover through the fifth row, or column E)',
      condition: {
        field: 'operation',
        value: ['delete_rows', 'insert_dimension', 'delete_columns'],
      },
      required: true,
    },
    {
      id: 'inheritFromBefore',
      title: 'Copy Formatting From Before',
      type: 'switch',
      condition: { field: 'operation', value: 'insert_dimension' },
      mode: 'advanced',
    },
    {
      id: 'sheetTitle',
      title: 'Sheet Name',
      type: 'short-input',
      placeholder: 'Name of the sheet/tab',
      condition: { field: 'operation', value: ['add_sheet', 'update_sheet_properties'] },
      required: { field: 'operation', value: 'add_sheet' },
    },
    {
      id: 'sheetIndex',
      title: 'Tab Position',
      type: 'short-input',
      placeholder: '0-based position of the tab (defaults to last)',
      condition: { field: 'operation', value: ['add_sheet', 'update_sheet_properties'] },
      mode: 'advanced',
    },
    {
      id: 'frozenRowCount',
      title: 'Frozen Rows',
      type: 'short-input',
      placeholder: 'Rows to freeze at the top (0 unfreezes)',
      condition: { field: 'operation', value: 'update_sheet_properties' },
    },
    {
      id: 'frozenColumnCount',
      title: 'Frozen Columns',
      type: 'short-input',
      placeholder: 'Columns to freeze at the left (0 unfreezes)',
      condition: { field: 'operation', value: 'update_sheet_properties' },
      mode: 'advanced',
    },
    {
      id: 'tabColor',
      title: 'Tab Color',
      type: 'short-input',
      placeholder: 'Hex color (e.g., #34A853)',
      condition: { field: 'operation', value: 'update_sheet_properties' },
      mode: 'advanced',
    },
    {
      id: 'hidden',
      title: 'Visibility',
      type: 'dropdown',
      options: [
        { label: 'Keep as is', id: 'keep' },
        { label: 'Hide sheet', id: 'true' },
        { label: 'Show sheet', id: 'false' },
      ],
      value: () => 'keep',
      condition: { field: 'operation', value: 'update_sheet_properties' },
      mode: 'advanced',
    },
    {
      id: 'find',
      title: 'Find',
      type: 'short-input',
      placeholder: 'Text to find',
      condition: { field: 'operation', value: 'find_replace' },
      required: true,
    },
    {
      id: 'replacement',
      title: 'Replace With',
      type: 'short-input',
      placeholder: 'Replacement text (empty removes the matches)',
      condition: { field: 'operation', value: 'find_replace' },
    },
    {
      id: 'range',
      title: 'Range',
      type: 'short-input',
      placeholder: 'A1 range without the sheet name (e.g., A2:D100). Empty for the whole sheet.',
      condition: { field: 'operation', value: GRID_RANGE_OPERATIONS },
      required: { field: 'operation', value: 'set_data_validation' },
    },
    {
      id: 'matchCase',
      title: 'Match Case',
      type: 'switch',
      condition: { field: 'operation', value: 'find_replace' },
      mode: 'advanced',
    },
    {
      id: 'matchEntireCell',
      title: 'Match Entire Cell',
      type: 'switch',
      condition: { field: 'operation', value: 'find_replace' },
      mode: 'advanced',
    },
    {
      id: 'searchByRegex',
      title: 'Use Regular Expression',
      type: 'switch',
      condition: { field: 'operation', value: 'find_replace' },
      mode: 'advanced',
    },
    {
      id: 'includeFormulas',
      title: 'Search Formulas',
      type: 'switch',
      condition: { field: 'operation', value: 'find_replace' },
      mode: 'advanced',
    },
    {
      id: 'sortColumn',
      title: 'Sort By Column',
      type: 'short-input',
      placeholder: 'Column letter (e.g., B)',
      condition: { field: 'operation', value: 'sort_range' },
      required: true,
    },
    {
      id: 'sortOrder',
      title: 'Sort Order',
      type: 'dropdown',
      options: [
        { label: 'Ascending (A→Z)', id: 'ASCENDING' },
        { label: 'Descending (Z→A)', id: 'DESCENDING' },
      ],
      value: () => 'ASCENDING',
      condition: { field: 'operation', value: 'sort_range' },
    },
    ...TEXT_STYLE_TOGGLES.map(({ id, title }) => ({
      id,
      title,
      type: 'dropdown' as const,
      options: KEEP_ON_OFF_OPTIONS,
      value: () => 'keep',
      condition: { field: 'operation', value: 'format_cells' },
      ...(id === 'bold' ? {} : { mode: 'advanced' as const }),
    })),
    {
      id: 'backgroundColor',
      title: 'Background Color',
      type: 'short-input',
      placeholder: 'Hex color (e.g., #FFF2CC)',
      condition: { field: 'operation', value: 'format_cells' },
    },
    {
      id: 'textColor',
      title: 'Text Color',
      type: 'short-input',
      placeholder: 'Hex color (e.g., #1A73E8)',
      condition: { field: 'operation', value: 'format_cells' },
      mode: 'advanced',
    },
    {
      id: 'fontSize',
      title: 'Font Size',
      type: 'short-input',
      placeholder: 'Font size in points',
      condition: { field: 'operation', value: 'format_cells' },
      mode: 'advanced',
    },
    {
      id: 'fontFamily',
      title: 'Font',
      type: 'short-input',
      placeholder: 'Font family (e.g., Roboto)',
      condition: { field: 'operation', value: 'format_cells' },
      mode: 'advanced',
    },
    {
      id: 'horizontalAlignment',
      title: 'Horizontal Alignment',
      type: 'dropdown',
      options: [
        { label: 'Keep as is', id: 'keep' },
        { label: 'Left', id: 'LEFT' },
        { label: 'Center', id: 'CENTER' },
        { label: 'Right', id: 'RIGHT' },
      ],
      value: () => 'keep',
      condition: { field: 'operation', value: 'format_cells' },
      mode: 'advanced',
    },
    {
      id: 'verticalAlignment',
      title: 'Vertical Alignment',
      type: 'dropdown',
      options: [
        { label: 'Keep as is', id: 'keep' },
        { label: 'Top', id: 'TOP' },
        { label: 'Middle', id: 'MIDDLE' },
        { label: 'Bottom', id: 'BOTTOM' },
      ],
      value: () => 'keep',
      condition: { field: 'operation', value: 'format_cells' },
      mode: 'advanced',
    },
    {
      id: 'wrapStrategy',
      title: 'Text Wrapping',
      type: 'dropdown',
      options: [
        { label: 'Keep as is', id: 'keep' },
        { label: 'Overflow', id: 'OVERFLOW_CELL' },
        { label: 'Wrap', id: 'WRAP' },
        { label: 'Clip', id: 'CLIP' },
      ],
      value: () => 'keep',
      condition: { field: 'operation', value: 'format_cells' },
      mode: 'advanced',
    },
    {
      id: 'numberFormatType',
      title: 'Number Format',
      type: 'dropdown',
      options: [
        { label: 'Keep as is', id: 'keep' },
        { label: 'Text', id: 'TEXT' },
        { label: 'Number', id: 'NUMBER' },
        { label: 'Percent', id: 'PERCENT' },
        { label: 'Currency', id: 'CURRENCY' },
        { label: 'Date', id: 'DATE' },
        { label: 'Time', id: 'TIME' },
        { label: 'Date and Time', id: 'DATE_TIME' },
        { label: 'Scientific', id: 'SCIENTIFIC' },
      ],
      value: () => 'keep',
      condition: { field: 'operation', value: 'format_cells' },
    },
    {
      id: 'numberFormatPattern',
      title: 'Number Format Pattern',
      type: 'short-input',
      placeholder: 'Optional pattern (e.g., #,##0.00 or yyyy-mm-dd)',
      condition: {
        field: 'operation',
        value: 'format_cells',
        and: { field: 'numberFormatType', value: 'keep', not: true },
      },
      mode: 'advanced',
    },
    {
      id: 'comparisonColumns',
      title: 'Compare Columns',
      type: 'short-input',
      placeholder: 'Column letters that define a duplicate (e.g., A,C). Empty compares all.',
      condition: { field: 'operation', value: 'delete_duplicates' },
    },
    {
      id: 'validationType',
      title: 'Validation',
      type: 'dropdown',
      options: [
        { label: 'Dropdown list', id: 'list' },
        { label: 'Checkbox', id: 'checkbox' },
        { label: 'Clear validation', id: 'clear' },
      ],
      value: () => 'list',
      condition: { field: 'operation', value: 'set_data_validation' },
    },
    {
      id: 'listValues',
      title: 'Dropdown Options',
      type: 'short-input',
      placeholder: 'Comma-separated options (e.g., Open, In progress, Done)',
      condition: {
        field: 'operation',
        value: 'set_data_validation',
        and: { field: 'validationType', value: 'list' },
      },
      required: true,
    },
    {
      id: 'strict',
      title: 'Reject Invalid Input',
      type: 'switch',
      condition: {
        field: 'operation',
        value: 'set_data_validation',
        and: { field: 'validationType', value: 'clear', not: true },
      },
      mode: 'advanced',
    },
    {
      id: 'inputMessage',
      title: 'Help Text',
      type: 'short-input',
      placeholder: 'Shown when a user selects a validated cell',
      condition: {
        field: 'operation',
        value: 'set_data_validation',
        and: { field: 'validationType', value: 'clear', not: true },
      },
      mode: 'advanced',
    },
    ...getTrigger('google_sheets_poller').subBlocks,
  ],
  tools: {
    access: [
      'google_sheets_read_v2',
      'google_sheets_write_v2',
      'google_sheets_update_v2',
      'google_sheets_append_v2',
      'google_sheets_clear_v2',
      'google_sheets_get_spreadsheet_v2',
      'google_sheets_create_spreadsheet_v2',
      'google_sheets_batch_get_v2',
      'google_sheets_batch_update_v2',
      'google_sheets_batch_clear_v2',
      'google_sheets_copy_sheet_v2',
      'google_sheets_delete_rows_v2',
      'google_sheets_delete_sheet_v2',
      'google_sheets_delete_spreadsheet_v2',
      'google_sheets_add_sheet_v2',
      'google_sheets_update_sheet_properties_v2',
      'google_sheets_insert_dimension_v2',
      'google_sheets_delete_columns_v2',
      'google_sheets_find_replace_v2',
      'google_sheets_sort_range_v2',
      'google_sheets_format_cells_v2',
      'google_sheets_delete_duplicates_v2',
      'google_sheets_trim_whitespace_v2',
      'google_sheets_set_data_validation_v2',
    ],
    config: {
      tool: createVersionedToolSelector({
        baseToolSelector: (params) => {
          switch (params.operation) {
            case 'read':
              return 'google_sheets_read'
            case 'write':
              return 'google_sheets_write'
            case 'update':
              return 'google_sheets_update'
            case 'append':
              return 'google_sheets_append'
            case 'clear':
              return 'google_sheets_clear'
            case 'get_info':
              return 'google_sheets_get_spreadsheet'
            case 'create':
              return 'google_sheets_create_spreadsheet'
            case 'batch_get':
              return 'google_sheets_batch_get'
            case 'batch_update':
              return 'google_sheets_batch_update'
            case 'batch_clear':
              return 'google_sheets_batch_clear'
            case 'copy_sheet':
              return 'google_sheets_copy_sheet'
            case 'delete_rows':
              return 'google_sheets_delete_rows'
            case 'delete_sheet':
              return 'google_sheets_delete_sheet'
            case 'delete_spreadsheet':
              return 'google_sheets_delete_spreadsheet'
            case 'add_sheet':
              return 'google_sheets_add_sheet'
            case 'update_sheet_properties':
              return 'google_sheets_update_sheet_properties'
            case 'insert_dimension':
              return 'google_sheets_insert_dimension'
            case 'delete_columns':
              return 'google_sheets_delete_columns'
            case 'find_replace':
              return 'google_sheets_find_replace'
            case 'sort_range':
              return 'google_sheets_sort_range'
            case 'format_cells':
              return 'google_sheets_format_cells'
            case 'delete_duplicates':
              return 'google_sheets_delete_duplicates'
            case 'trim_whitespace':
              return 'google_sheets_trim_whitespace'
            case 'set_data_validation':
              return 'google_sheets_set_data_validation'
            default:
              throw new Error(`Invalid Google Sheets operation: ${params.operation}`)
          }
        },
        suffix: '_v2',
        fallbackToolId: 'google_sheets_read_v2',
      }),
      params: (params, context) => {
        const {
          oauthCredential,
          values,
          spreadsheetId,
          sheetName,
          cellRange,
          title,
          sheetTitles,
          ranges,
          batchData,
          sheetId,
          destinationSpreadsheetId,
          deleteSheetId,
          startIndex,
          endIndex,
          filterColumn,
          filterValue,
          filterMatchType,
          majorDimension,
          appendValueInputOption,
          dimension,
          inheritFromBefore,
          sheetTitle,
          sheetIndex,
          frozenRowCount,
          frozenColumnCount,
          tabColor,
          hidden,
          find,
          replacement,
          range,
          matchCase,
          matchEntireCell,
          searchByRegex,
          includeFormulas,
          sortColumn,
          sortOrder,
          bold,
          italic,
          underline,
          strikethrough,
          backgroundColor,
          textColor,
          fontSize,
          fontFamily,
          horizontalAlignment,
          verticalAlignment,
          wrapStrategy,
          numberFormatType,
          numberFormatPattern,
          comparisonColumns,
          validationType,
          listValues,
          strict,
          inputMessage,
          ...rest
        } = params

        const operation = mapperOperation(params, context)

        /** A model sends JSON-typed tool params already parsed; the canvas sends JSON text. */
        const parseJsonInput = (value: unknown) =>
          typeof value !== 'string' && isToolCall(context) ? value : JSON.parse(value as string)

        if (operation === 'create') {
          const sheetTitlesArray =
            Array.isArray(sheetTitles) && isToolCall(context)
              ? sheetTitles
              : sheetTitles
                ? (sheetTitles as string).split(',').map((s: string) => s.trim())
                : undefined
          return {
            title: (title as string)?.trim(),
            sheetTitles: sheetTitlesArray,
            oauthCredential,
          }
        }

        const rawSpreadsheetId =
          spreadsheetId ||
          (operation === 'copy_sheet' ? toolCallArg(context, rest.sourceSpreadsheetId) : undefined)
        const effectiveSpreadsheetId = rawSpreadsheetId ? String(rawSpreadsheetId).trim() : ''

        if (!effectiveSpreadsheetId) {
          throw new Error('Spreadsheet ID is required.')
        }

        if (operation === 'get_info') {
          return {
            spreadsheetId: effectiveSpreadsheetId,
            oauthCredential,
          }
        }

        if (operation === 'batch_get') {
          const parsedRanges = ranges ? parseJsonInput(ranges) : []
          return {
            spreadsheetId: effectiveSpreadsheetId,
            ranges: parsedRanges,
            oauthCredential,
            ...(majorDimension ? { majorDimension } : {}),
            ...(rest.valueRenderOption ? { valueRenderOption: rest.valueRenderOption } : {}),
            ...(rest.dateTimeRenderOption
              ? { dateTimeRenderOption: rest.dateTimeRenderOption }
              : {}),
          }
        }

        if (operation === 'batch_update') {
          const parsedData = batchData
            ? JSON.parse(batchData as string)
            : (toolCallArg(context, rest.data) ?? [])
          return {
            ...rest,
            spreadsheetId: effectiveSpreadsheetId,
            data: parsedData,
            oauthCredential,
          }
        }

        if (operation === 'batch_clear') {
          const parsedRanges = ranges ? parseJsonInput(ranges) : []
          return {
            spreadsheetId: effectiveSpreadsheetId,
            ranges: parsedRanges,
            oauthCredential,
          }
        }

        if (operation === 'copy_sheet') {
          return {
            sourceSpreadsheetId: effectiveSpreadsheetId,
            sheetId: Number.parseInt(sheetId as string, 10),
            destinationSpreadsheetId: (destinationSpreadsheetId as string)?.trim(),
            oauthCredential,
          }
        }

        if (operation === 'delete_spreadsheet') {
          return {
            spreadsheetId: effectiveSpreadsheetId,
            oauthCredential,
          }
        }

        if (operation === 'delete_sheet') {
          const parsedSheetId = Number.parseInt(
            (deleteSheetId ?? toolCallArg(context, sheetId)) as string,
            10
          )
          if (Number.isNaN(parsedSheetId)) {
            throw new Error('Sheet ID must be a valid number')
          }
          return {
            spreadsheetId: effectiveSpreadsheetId,
            sheetId: parsedSheetId,
            oauthCredential,
          }
        }

        if (operation === 'delete_rows') {
          const parsedSheetId = Number.parseInt(
            (deleteSheetId ?? toolCallArg(context, sheetId)) as string,
            10
          )
          const parsedStartIndex = Number.parseInt(startIndex as string, 10)
          const parsedEndIndex = Number.parseInt(endIndex as string, 10)
          if (
            Number.isNaN(parsedSheetId) ||
            Number.isNaN(parsedStartIndex) ||
            Number.isNaN(parsedEndIndex)
          ) {
            throw new Error('Sheet ID, start index, and end index must be valid numbers')
          }
          return {
            spreadsheetId: effectiveSpreadsheetId,
            sheetId: parsedSheetId,
            startIndex: parsedStartIndex,
            endIndex: parsedEndIndex,
            oauthCredential,
          }
        }

        if (STRUCTURE_OPERATIONS.has(operation)) {
          return failToolCallOnError(context, () =>
            mapStructureParams(operation, {
              ...params,
              spreadsheetId: effectiveSpreadsheetId,
              sheetId: blockFieldOrToolArg(context, deleteSheetId, sheetId),
              title: blockFieldOrToolArg(context, sheetTitle, title),
              index: blockFieldOrToolArg(context, sheetIndex, rest.index),
            })
          )
        }

        const effectiveSheetName = sheetName ? String(sheetName).trim() : ''

        if (!effectiveSheetName) {
          throw new Error('Sheet name is required. Please select or enter a sheet name.')
        }

        const parsedValues = values ? parseJsonInput(values) : undefined

        return {
          ...rest,
          spreadsheetId: effectiveSpreadsheetId,
          sheetName: effectiveSheetName,
          cellRange: cellRange ? (cellRange as string).trim() : undefined,
          values: parsedValues,
          oauthCredential,
          ...(filterColumn ? { filterColumn: (filterColumn as string).trim() } : {}),
          ...(filterValue !== undefined && filterValue !== ''
            ? { filterValue: filterValue as string }
            : {}),
          ...(filterMatchType ? { filterMatchType: filterMatchType as string } : {}),
          ...(operation === 'append'
            ? {
                valueInputOption:
                  appendValueInputOption ||
                  toolCallArg(context, rest.valueInputOption) ||
                  undefined,
              }
            : {}),
          majorDimension: operation === 'read' ? toolCallArg(context, majorDimension) : undefined,
        }
      },
    },
  },
  inputs: {
    operation: { type: 'string', description: 'Operation to perform' },
    oauthCredential: { type: 'string', description: 'Google Sheets access token' },
    spreadsheetId: { type: 'string', description: 'Spreadsheet identifier (canonical param)' },
    sheetName: { type: 'string', description: 'Name of the sheet/tab (canonical param)' },
    cellRange: { type: 'string', description: 'Cell range (e.g., A1:D10)' },
    values: { type: 'string', description: 'Cell values data' },
    valueInputOption: { type: 'string', description: 'Value input option' },
    appendValueInputOption: { type: 'string', description: 'Value input option for Append' },
    insertDataOption: { type: 'string', description: 'Data insertion option' },
    includeValuesInResponse: {
      type: 'boolean',
      description: 'Return the values of the updated cells in updatedData',
    },
    valueRenderOption: {
      type: 'string',
      description: 'How read values are rendered: FORMATTED_VALUE, UNFORMATTED_VALUE, or FORMULA',
    },
    dateTimeRenderOption: {
      type: 'string',
      description: 'How read dates are rendered: SERIAL_NUMBER or FORMATTED_STRING',
    },
    majorDimension: {
      type: 'string',
      description: 'Major dimension of batch read values: ROWS or COLUMNS',
    },
    title: { type: 'string', description: 'Title for new spreadsheet' },
    sheetTitles: { type: 'string', description: 'Comma-separated sheet names for new spreadsheet' },
    ranges: { type: 'string', description: 'JSON array of ranges for batch operations' },
    batchData: { type: 'string', description: 'JSON array of data for batch update' },
    sheetId: { type: 'string', description: 'Numeric sheet ID for copy operation' },
    destinationSpreadsheetId: {
      type: 'string',
      description: 'Destination spreadsheet ID for copy',
    },
    deleteSheetId: {
      type: 'string',
      description: 'Numeric sheet ID the sheet-level operations act on',
    },
    startIndex: {
      type: 'string',
      description: 'Start row or column index (0-based, inclusive)',
    },
    endIndex: {
      type: 'string',
      description: 'End row or column index (0-based, exclusive)',
    },
    dimension: { type: 'string', description: 'What to insert: ROWS or COLUMNS' },
    inheritFromBefore: {
      type: 'boolean',
      description: 'Copy formatting from the row/column before the insertion',
    },
    sheetTitle: { type: 'string', description: 'Name of the sheet/tab to add or rename to' },
    sheetIndex: { type: 'string', description: '0-based position of the tab' },
    frozenRowCount: { type: 'string', description: 'Rows to freeze at the top' },
    frozenColumnCount: { type: 'string', description: 'Columns to freeze at the left' },
    tabColor: { type: 'string', description: 'Tab color as a hex value' },
    hidden: { type: 'string', description: 'keep, true (hide) or false (show)' },
    find: { type: 'string', description: 'Text to find' },
    replacement: { type: 'string', description: 'Replacement text' },
    range: { type: 'string', description: 'A1 range on the chosen sheet, without the sheet name' },
    matchCase: { type: 'boolean', description: 'Case-sensitive find' },
    matchEntireCell: { type: 'boolean', description: 'Find must match the whole cell' },
    searchByRegex: { type: 'boolean', description: 'Treat the find text as a regular expression' },
    includeFormulas: { type: 'boolean', description: 'Also search inside formulas' },
    sortColumn: { type: 'string', description: 'Column letter to sort by' },
    sortOrder: { type: 'string', description: 'ASCENDING or DESCENDING' },
    bold: { type: 'string', description: 'keep, true or false' },
    italic: { type: 'string', description: 'keep, true or false' },
    underline: { type: 'string', description: 'keep, true or false' },
    strikethrough: { type: 'string', description: 'keep, true or false' },
    backgroundColor: { type: 'string', description: 'Cell background color as a hex value' },
    textColor: { type: 'string', description: 'Text color as a hex value' },
    fontSize: { type: 'string', description: 'Font size in points' },
    fontFamily: { type: 'string', description: 'Font family' },
    horizontalAlignment: { type: 'string', description: 'keep, LEFT, CENTER or RIGHT' },
    verticalAlignment: { type: 'string', description: 'keep, TOP, MIDDLE or BOTTOM' },
    wrapStrategy: { type: 'string', description: 'keep, OVERFLOW_CELL, WRAP or CLIP' },
    numberFormatType: { type: 'string', description: 'keep or a Sheets number format type' },
    numberFormatPattern: { type: 'string', description: 'Number format pattern' },
    comparisonColumns: {
      type: 'string',
      description: 'Comma-separated column letters that define a duplicate',
    },
    validationType: { type: 'string', description: 'list, checkbox or clear' },
    listValues: { type: 'string', description: 'Comma-separated dropdown options' },
    strict: { type: 'boolean', description: 'Reject input that fails validation' },
    inputMessage: { type: 'string', description: 'Help text for validated cells' },
    filterColumn: {
      type: 'string',
      description: 'Column header name to filter the read rows on (within the read range)',
    },
    filterValue: { type: 'string', description: 'Value to match against the filter column' },
    filterMatchType: {
      type: 'string',
      description:
        'Match type: contains, not_contains, exact, not_equals, starts_with, ends_with, gt, gte, lt, or lte',
    },
  },
  outputs: {
    sheetName: {
      type: 'string',
      description: 'Name of the sheet',
      condition: { field: 'operation', value: ['read', 'clear'] },
    },
    range: {
      type: 'string',
      description: 'Range that was read',
      condition: { field: 'operation', value: 'read' },
    },
    values: {
      type: 'json',
      description: 'Cell values as 2D array',
      condition: { field: 'operation', value: 'read' },
    },
    mayBeTruncated: {
      type: 'boolean',
      description:
        'Present when no cell range was given: true when the data reaches row 1000 or column Z of the default A1:Z1000 range, so the sheet may hold more',
      condition: { field: 'operation', value: 'read' },
    },
    filter: {
      type: 'json',
      description:
        'Filter summary (present only when a filter was requested): applied, column, matchType, columnFound, matchedRows, totalRows',
      condition: { field: 'operation', value: 'read' },
    },
    majorDimension: {
      type: 'string',
      description: 'Major dimension of the returned values (ROWS or COLUMNS)',
      condition: { field: 'operation', value: 'read' },
    },
    updatedData: {
      type: 'json',
      description:
        'Values of the updated cells (range, majorDimension, values), present only when Return Updated Values is on',
      condition: { field: 'operation', value: ['write', 'update', 'append'] },
    },
    updatedRange: {
      type: 'string',
      description: 'Updated range',
      condition: { field: 'operation', value: ['write', 'update', 'append'] },
    },
    updatedRows: {
      type: 'number',
      description: 'Updated rows count',
      condition: { field: 'operation', value: ['write', 'update', 'append'] },
    },
    updatedColumns: {
      type: 'number',
      description: 'Updated columns count',
      condition: { field: 'operation', value: ['write', 'update', 'append'] },
    },
    updatedCells: {
      type: 'number',
      description: 'Updated cells count',
      condition: { field: 'operation', value: ['write', 'update', 'append'] },
    },
    tableRange: {
      type: 'string',
      description: 'Table range',
      condition: { field: 'operation', value: 'append' },
    },
    clearedRange: {
      type: 'string',
      description: 'Range that was cleared',
      condition: { field: 'operation', value: 'clear' },
    },
    spreadsheetId: {
      type: 'string',
      description: 'Spreadsheet ID',
      condition: {
        field: 'operation',
        value: [
          'get_info',
          'create',
          'batch_get',
          'batch_update',
          'batch_clear',
          'delete_rows',
          'delete_sheet',
          'delete_spreadsheet',
          'add_sheet',
          'update_sheet_properties',
          'insert_dimension',
          'delete_columns',
          'find_replace',
          'sort_range',
          'format_cells',
          'delete_duplicates',
          'trim_whitespace',
          'set_data_validation',
        ],
      },
    },
    title: {
      type: 'string',
      description: 'Spreadsheet title (or the sheet title for copy_sheet and add_sheet)',
      condition: { field: 'operation', value: ['get_info', 'create', 'copy_sheet', 'add_sheet'] },
    },
    sheets: {
      type: 'json',
      description: 'List of sheets in the spreadsheet',
      condition: { field: 'operation', value: ['get_info', 'create'] },
    },
    locale: {
      type: 'string',
      description: 'Spreadsheet locale',
      condition: { field: 'operation', value: 'get_info' },
    },
    timeZone: {
      type: 'string',
      description: 'Spreadsheet time zone',
      condition: { field: 'operation', value: 'get_info' },
    },
    spreadsheetUrl: {
      type: 'string',
      description: 'Spreadsheet URL',
      condition: { field: 'operation', value: ['get_info', 'create'] },
    },
    valueRanges: {
      type: 'json',
      description: 'Array of value ranges read from the spreadsheet',
      condition: { field: 'operation', value: 'batch_get' },
    },
    totalUpdatedRows: {
      type: 'number',
      description: 'Total rows updated',
      condition: { field: 'operation', value: 'batch_update' },
    },
    totalUpdatedColumns: {
      type: 'number',
      description: 'Total columns updated',
      condition: { field: 'operation', value: 'batch_update' },
    },
    totalUpdatedCells: {
      type: 'number',
      description: 'Total cells updated',
      condition: { field: 'operation', value: 'batch_update' },
    },
    totalUpdatedSheets: {
      type: 'number',
      description: 'Total sheets updated',
      condition: { field: 'operation', value: 'batch_update' },
    },
    responses: {
      type: 'json',
      description: 'Array of update responses for each range',
      condition: { field: 'operation', value: 'batch_update' },
    },
    clearedRanges: {
      type: 'json',
      description: 'Array of ranges that were cleared',
      condition: { field: 'operation', value: 'batch_clear' },
    },
    sheetId: {
      type: 'number',
      description: 'ID of the copied or added sheet, or of the sheet the operation acted on',
      condition: {
        field: 'operation',
        value: [
          'copy_sheet',
          'delete_rows',
          'add_sheet',
          'update_sheet_properties',
          'insert_dimension',
          'delete_columns',
          'sort_range',
          'format_cells',
          'delete_duplicates',
          'trim_whitespace',
          'set_data_validation',
        ],
      },
    },
    index: {
      type: 'number',
      description: 'Position/index of the copied or added sheet',
      condition: { field: 'operation', value: ['copy_sheet', 'add_sheet'] },
    },
    rowCount: {
      type: 'number',
      description: 'Rows in the added sheet',
      condition: { field: 'operation', value: 'add_sheet' },
    },
    columnCount: {
      type: 'number',
      description: 'Columns in the added sheet',
      condition: { field: 'operation', value: 'add_sheet' },
    },
    updatedFields: {
      type: 'json',
      description: 'The sheet properties or cell format fields that were changed',
      condition: { field: 'operation', value: ['update_sheet_properties', 'format_cells'] },
    },
    dimension: {
      type: 'string',
      description: 'ROWS or COLUMNS',
      condition: { field: 'operation', value: 'insert_dimension' },
    },
    startIndex: {
      type: 'number',
      description: 'Start index of the inserted or deleted range (inclusive)',
      condition: { field: 'operation', value: ['insert_dimension', 'delete_columns'] },
    },
    endIndex: {
      type: 'number',
      description: 'End index of the inserted or deleted range (exclusive)',
      condition: { field: 'operation', value: ['insert_dimension', 'delete_columns'] },
    },
    occurrencesChanged: {
      type: 'number',
      description: 'Number of occurrences replaced',
      condition: { field: 'operation', value: 'find_replace' },
    },
    valuesChanged: {
      type: 'number',
      description: 'Number of non-formula cells changed',
      condition: { field: 'operation', value: 'find_replace' },
    },
    formulasChanged: {
      type: 'number',
      description: 'Number of formula cells changed',
      condition: { field: 'operation', value: 'find_replace' },
    },
    rowsChanged: {
      type: 'number',
      description: 'Number of rows changed',
      condition: { field: 'operation', value: 'find_replace' },
    },
    sheetsChanged: {
      type: 'number',
      description: 'Number of sheets changed',
      condition: { field: 'operation', value: 'find_replace' },
    },
    sortColumn: {
      type: 'string',
      description: 'Column the rows were sorted by',
      condition: { field: 'operation', value: 'sort_range' },
    },
    sortOrder: {
      type: 'string',
      description: 'ASCENDING or DESCENDING',
      condition: { field: 'operation', value: 'sort_range' },
    },
    duplicatesRemovedCount: {
      type: 'number',
      description: 'Number of duplicate rows removed',
      condition: { field: 'operation', value: 'delete_duplicates' },
    },
    cellsChangedCount: {
      type: 'number',
      description: 'Number of cells whose whitespace was trimmed',
      condition: { field: 'operation', value: 'trim_whitespace' },
    },
    validationType: {
      type: 'string',
      description: 'list, checkbox or clear',
      condition: { field: 'operation', value: 'set_data_validation' },
    },
    sheetType: {
      type: 'string',
      description: 'Type of the sheet (GRID, CHART, etc.)',
      condition: { field: 'operation', value: 'copy_sheet' },
    },
    destinationSpreadsheetId: {
      type: 'string',
      description: 'ID of the destination spreadsheet',
      condition: { field: 'operation', value: 'copy_sheet' },
    },
    destinationSpreadsheetUrl: {
      type: 'string',
      description: 'URL of the destination spreadsheet',
      condition: { field: 'operation', value: 'copy_sheet' },
    },
    deletedRowRange: {
      type: 'string',
      description: 'Description of the deleted row range',
      condition: { field: 'operation', value: 'delete_rows' },
    },
    deletedSheetId: {
      type: 'number',
      description: 'The numeric ID of the deleted sheet',
      condition: { field: 'operation', value: 'delete_sheet' },
    },
    deleted: {
      type: 'boolean',
      description: 'Whether the spreadsheet was successfully deleted',
      condition: { field: 'operation', value: 'delete_spreadsheet' },
    },
    metadata: {
      type: 'json',
      description: 'Spreadsheet metadata including ID and URL',
      condition: {
        field: 'operation',
        value: [
          'read',
          'write',
          'update',
          'append',
          'clear',
          'batch_get',
          'batch_update',
          'batch_clear',
          'delete_rows',
          'delete_sheet',
          'add_sheet',
          'update_sheet_properties',
          'insert_dimension',
          'delete_columns',
          'find_replace',
          'sort_range',
          'format_cells',
          'delete_duplicates',
          'trim_whitespace',
          'set_data_validation',
        ],
      },
    },
  },
  triggers: {
    enabled: true,
    available: ['google_sheets_poller'],
  },
}

export const GoogleSheetsBlockMeta = {
  tags: ['spreadsheet', 'google-workspace', 'data-analytics'],
  url: 'https://workspace.google.com/products/sheets',
  templates: [
    {
      icon: GoogleSheetsIcon,
      title: 'Google Sheets approval gate',
      prompt:
        'Build a workflow that watches a Google Sheets row for a status change to "review", posts the row context to Slack with approval buttons, and writes the decision back.',
      modules: ['agent', 'workflows'],
      category: 'operations',
      tags: ['team', 'automation'],
      alsoIntegrations: ['slack'],
    },
    {
      icon: GoogleSheetsIcon,
      title: 'Google Sheets to Stripe payouts',
      prompt:
        'Create a workflow that reads a Google Sheets payouts ledger, validates each row, processes Stripe payouts in batches, and writes the result and Stripe ID back.',
      modules: ['agent', 'workflows'],
      category: 'operations',
      tags: ['finance', 'automation'],
      alsoIntegrations: ['stripe'],
    },
    {
      icon: GoogleSheetsIcon,
      title: 'Google Sheets CRM updater',
      prompt:
        'Build a scheduled workflow that pulls Salesforce opportunities, refreshes the Google Sheets spreadsheet that ops uses for weekly forecasting, and notes the last-updated timestamp.',
      modules: ['scheduled', 'agent', 'workflows'],
      category: 'sales',
      tags: ['sales', 'reporting'],
      alsoIntegrations: ['salesforce'],
    },
    {
      icon: GoogleSheetsIcon,
      title: 'Google Sheets data validator',
      prompt:
        'Create a scheduled workflow that validates a Google Sheets spreadsheet against a typed schema, flags rows with errors, writes a remediation column, and emails the sheet owner.',
      modules: ['scheduled', 'agent', 'workflows'],
      category: 'operations',
      tags: ['team', 'analysis'],
      alsoIntegrations: ['gmail'],
    },
    {
      icon: GoogleSheetsIcon,
      title: 'Google Sheets inventory sync',
      prompt:
        'Build a workflow that pulls Shopify inventory into Google Sheets hourly, calculates days-of-cover, and highlights items needing reorder for the ops team.',
      modules: ['scheduled', 'agent', 'workflows'],
      category: 'operations',
      tags: ['ecommerce', 'sync'],
      alsoIntegrations: ['shopify'],
    },
    {
      icon: GoogleSheetsIcon,
      title: 'Google Sheets forms cleanup',
      prompt:
        'Create a workflow that normalizes Google Sheets data submitted from Google Forms — title casing, phone formats, deduplication — and writes clean rows to a downstream sheet.',
      modules: ['agent', 'workflows'],
      category: 'operations',
      tags: ['automation', 'analysis'],
      alsoIntegrations: ['google_forms'],
    },

    {
      icon: GoogleSheetsIcon,
      title: 'Send Slack messages from Google Sheets',
      prompt:
        'Build a workflow that watches a Google Sheets spreadsheet for new rows or changes, then posts formatted Slack updates to keep stakeholders informed in real time.',
      modules: ['agent', 'workflows'],
      category: 'productivity',
      tags: ['automation', 'communication'],
      featured: true,
      alsoIntegrations: ['slack'],
    },
    {
      icon: GoogleSheetsIcon,
      title: 'Sync Google Sheets data into Notion',
      prompt:
        'Create an agent that reads rows from Google Sheets and transforms them into structured Notion database entries for richer documentation and cross-team project tracking.',
      modules: ['agent', 'workflows'],
      category: 'productivity',
      tags: ['automation', 'communication'],
      featured: true,
      alsoIntegrations: ['notion'],
    },
  ],
  skills: [
    {
      name: 'read-sheet-data',
      description: 'Read rows from a Google Sheet, optionally filtering by a column value.',
      content:
        '# Read Sheet Data\n\nPull data out of a spreadsheet tab.\n\n## Steps\n1. Select the spreadsheet and the Sheet (tab) to read.\n2. Optionally set a Cell Range (e.g., A1:D100); leave blank to read A1:Z1000, and check mayBeTruncated to see whether the data reached its edge.\n3. To narrow rows, set Filter Column (a header name), Filter Value, and Match Type (contains, exact, gt, etc.).\n4. Run the Read Data operation and treat the first row as headers if present.\n\n## Output\nReturn the rows (as a 2D array or labeled objects keyed by header), the range read, and a filter summary if a filter was applied. Note the row count.',
    },
    {
      name: 'append-rows-to-sheet',
      description: 'Add new rows to the end of a Google Sheet without overwriting existing data.',
      content:
        '# Append Rows to a Sheet\n\nAdd records to the bottom of a tab.\n\n## Steps\n1. Select the spreadsheet and Sheet (tab).\n2. Build the Values as a JSON array of arrays (each inner array is a row) or array of objects keyed by column.\n3. Set Insert Data Option to Insert Rows so existing data is not overwritten.\n4. Choose Value Input Option: User Entered (parses formulas/dates) or Raw.\n5. Run the Append Data operation.\n\n## Output\nConfirm the append: updated range, rows added, and the table range. Ensure column order matches the sheet headers.',
    },
    {
      name: 'update-cells',
      description: 'Write or update values in a specific range of a Google Sheet.',
      content:
        '# Update Cells\n\nWrite values into a targeted range.\n\n## Steps\n1. Select the spreadsheet and Sheet (tab) and set the Cell Range to write (e.g., B2:D2).\n2. Build the Values JSON so its dimensions match the range.\n3. Pick Value Input Option: User Entered to evaluate formulas, or Raw to store literal text.\n4. Run the Update Data operation (use Write Data to set a fresh block).\n\n## Output\nConfirm updated range and the count of updated cells/rows/columns. If writing formulas, confirm User Entered was used so they evaluate.',
    },
    {
      name: 'create-spreadsheet',
      description: 'Create a new Google Sheets spreadsheet with named tabs and return its link.',
      content:
        '# Create a Spreadsheet\n\nStand up a new spreadsheet.\n\n## Steps\n1. Set the Spreadsheet Title.\n2. Optionally provide Sheet Names as a comma-separated list (e.g., "Data, Summary").\n3. Run the Create Spreadsheet operation and capture the spreadsheet ID and URL.\n4. Follow up with Write or Append operations to populate the tabs.\n\n## Output\nReturn the new spreadsheet title, ID, URL, and the list of sheets created. Hand back the ID so subsequent steps can write to it.',
    },
  ],
} as const satisfies BlockMeta

export const GoogleSheetsV2BlockMeta = {
  tags: ['spreadsheet', 'google-workspace', 'data-analytics'],
  url: 'https://workspace.google.com/products/sheets',
} as const satisfies BlockMeta
