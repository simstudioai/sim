import { toStringOrNull } from '@sim/utils/coerce'
import { ErrorExtractorId } from '@/tools/error-extractors'
import {
  EXCEL_RANGE_OUTPUTS,
  EXCEL_TABLE_PARAM,
  EXCEL_WORKBOOK_PARAMS,
  excelHeaders,
  excelTableUrl,
  mapExcelRange,
  readExcelJson,
} from '@/tools/microsoft_excel/shared'
import type { ExcelRangeResponse, ExcelTableParams } from '@/tools/microsoft_excel/types'
import type { ToolConfig } from '@/tools/types'

export const convertTableToRangeTool: ToolConfig<ExcelTableParams, ExcelRangeResponse> = {
  id: 'microsoft_excel_convert_table_to_range',
  name: 'Microsoft Excel Convert Table to Range',
  description:
    'Convert a table in a Microsoft Excel workbook into a plain cell range, keeping its data and removing the table.',
  version: '1.0.0',
  effect: 'write',
  oauth: { required: true, provider: 'microsoft-excel' },
  errorExtractor: ErrorExtractorId.MICROSOFT_EXCEL_ERRORS,
  params: { ...EXCEL_WORKBOOK_PARAMS, tableName: EXCEL_TABLE_PARAM },
  request: {
    url: (params) => `${excelTableUrl(params)}/convertToRange`,
    method: 'POST',
    headers: excelHeaders,
  },
  transformResponse: async (response) => {
    const data = await readExcelJson(response)
    return {
      success: true,
      output: { ...mapExcelRange(data), range: toStringOrNull(data.address) },
    }
  },
  outputs: {
    ...EXCEL_RANGE_OUTPUTS,
    range: { type: 'string', nullable: true, description: 'Address of the former table cells.' },
  },
}
