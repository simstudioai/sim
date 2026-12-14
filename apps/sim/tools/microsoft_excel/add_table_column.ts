import { ErrorExtractorId } from '@/tools/error-extractors'
import {
  EXCEL_ROW_INPUT,
  EXCEL_TABLE_COLUMN_OUTPUT,
  EXCEL_TABLE_PARAM,
  EXCEL_WORKBOOK_PARAMS,
  excelHeaders,
  excelInteger,
  excelTableUrl,
  mapExcelTableColumn,
  normalizeExcelValues,
  readExcelJson,
} from '@/tools/microsoft_excel/shared'
import type {
  ExcelAddTableColumnParams,
  ExcelTableColumnResponse,
} from '@/tools/microsoft_excel/types'
import type { ToolConfig } from '@/tools/types'

export const addTableColumnTool: ToolConfig<ExcelAddTableColumnParams, ExcelTableColumnResponse> = {
  id: 'microsoft_excel_add_table_column',
  name: 'Microsoft Excel Add Table Column',
  description: 'Add a column to a table in a Microsoft Excel workbook.',
  version: '1.0.0',
  effect: 'write',
  oauth: { required: true, provider: 'microsoft-excel' },
  errorExtractor: ErrorExtractorId.MICROSOFT_EXCEL_ERRORS,
  params: {
    ...EXCEL_WORKBOOK_PARAMS,
    tableName: EXCEL_TABLE_PARAM,
    index: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Zero-based position for the new column; the column already there shifts right. Omit to add the column at the end of the table.',
    },
    name: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Header name for the new column. Excel names it automatically when omitted.',
    },
    values: {
      type: 'array',
      items: EXCEL_ROW_INPUT,
      required: false,
      visibility: 'user-or-llm',
      description:
        'Column values as a two-dimensional array with one cell per row, starting with the header row (e.g., [["Status"], ["Open"], ["Closed"]]). The row count must match the table, including the header row.',
    },
  },
  request: {
    url: (params) => `${excelTableUrl(params)}/columns/add`,
    method: 'POST',
    headers: excelHeaders,
    body: (params) => {
      const name = params.name?.trim()
      const values =
        params.values === undefined || params.values === null
          ? undefined
          : normalizeExcelValues(params.values, { matrixOnly: true })
      if (values?.some((row) => row.length !== 1))
        throw new Error('Column values must contain exactly one cell per row')
      return {
        index:
          params.index === undefined || params.index === null
            ? null
            : excelInteger(params.index, 'index'),
        ...(name ? { name } : {}),
        ...(values ? { values } : {}),
      }
    },
  },
  transformResponse: async (response) => ({
    success: true,
    output: { column: mapExcelTableColumn(await readExcelJson(response)) },
  }),
  outputs: { column: { ...EXCEL_TABLE_COLUMN_OUTPUT } },
}
