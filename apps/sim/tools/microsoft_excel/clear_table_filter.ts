import { ErrorExtractorId } from '@/tools/error-extractors'
import {
  assertExcelSuccess,
  EXCEL_COLUMN_PARAM,
  EXCEL_TABLE_PARAM,
  EXCEL_WORKBOOK_PARAMS,
  excelHeaders,
  excelTableUrl,
} from '@/tools/microsoft_excel/shared'
import type {
  ExcelClearTableFilterResponse,
  ExcelTableColumnParams,
} from '@/tools/microsoft_excel/types'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const clearTableFilterTool: ToolConfig<
  ExcelTableColumnParams,
  ExcelClearTableFilterResponse
> = {
  id: 'microsoft_excel_clear_table_filter',
  name: 'Microsoft Excel Clear Table Filter',
  description: 'Clear the filter on a table column in a Microsoft Excel workbook.',
  version: '1.0.0',
  effect: 'write',
  oauth: { required: true, provider: 'microsoft-excel' },
  errorExtractor: ErrorExtractorId.MICROSOFT_EXCEL_ERRORS,
  params: {
    ...EXCEL_WORKBOOK_PARAMS,
    tableName: EXCEL_TABLE_PARAM,
    columnName: EXCEL_COLUMN_PARAM,
  },
  request: {
    url: (params) =>
      `${excelTableUrl(params)}/columns/${safeUrlPathSegment(params.columnName, 'columnName')}/filter/clear`,
    method: 'POST',
    headers: excelHeaders,
  },
  transformResponse: async (response) => {
    await assertExcelSuccess(response)
    return { success: true, output: { cleared: true } }
  },
  outputs: { cleared: { type: 'boolean', description: 'Whether the column filter was cleared.' } },
}
