import { ErrorExtractorId } from '@/tools/error-extractors'
import {
  EXCEL_LIST_PARAMS,
  EXCEL_PAGE_OUTPUTS,
  EXCEL_RETRY_CONFIG,
  EXCEL_TABLE_COLUMN_OUTPUT,
  EXCEL_TABLE_PARAM,
  EXCEL_WORKBOOK_PARAMS,
  excelHeaders,
  excelPageUrl,
  excelTableUrl,
  mapExcelTableColumn,
  readExcelJson,
} from '@/tools/microsoft_excel/shared'
import type {
  ExcelListTableColumnsParams,
  ExcelTableColumnsResponse,
} from '@/tools/microsoft_excel/types'
import type { ToolConfig } from '@/tools/types'

export const listTableColumnsTool: ToolConfig<
  ExcelListTableColumnsParams,
  ExcelTableColumnsResponse
> = {
  id: 'microsoft_excel_list_table_columns',
  name: 'Microsoft Excel List Table Columns',
  description: 'List the columns of a table in a Microsoft Excel workbook, with their values.',
  version: '1.0.0',
  effect: 'read',
  oauth: { required: true, provider: 'microsoft-excel' },
  errorExtractor: ErrorExtractorId.MICROSOFT_EXCEL_ERRORS,
  params: { ...EXCEL_WORKBOOK_PARAMS, tableName: EXCEL_TABLE_PARAM, ...EXCEL_LIST_PARAMS },
  request: {
    url: (params) => excelPageUrl(`${excelTableUrl(params)}/columns`, params),
    method: 'GET',
    headers: excelHeaders,
    retry: EXCEL_RETRY_CONFIG,
  },
  transformResponse: async (response) => {
    const data = await readExcelJson(response)
    if (!Array.isArray(data.value))
      throw new Error('Microsoft Graph returned an invalid collection')
    const columns = data.value.map(mapExcelTableColumn)
    return {
      success: true,
      output: {
        columns,
        count: columns.length,
        nextLink: typeof data['@odata.nextLink'] === 'string' ? data['@odata.nextLink'] : null,
      },
    }
  },
  outputs: {
    columns: {
      type: 'array',
      description: 'Table columns in this page.',
      items: { ...EXCEL_TABLE_COLUMN_OUTPUT },
    },
    ...EXCEL_PAGE_OUTPUTS,
  },
}
