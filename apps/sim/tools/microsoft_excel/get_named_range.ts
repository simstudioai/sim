import { toStringOrNull } from '@sim/utils/coerce'
import { ErrorExtractorId } from '@/tools/error-extractors'
import {
  EXCEL_RANGE_OUTPUTS,
  EXCEL_RETRY_CONFIG,
  EXCEL_VALUES_OUTPUT,
  EXCEL_WORKBOOK_PARAMS,
  excelHeaders,
  excelWorkbookUrl,
  mapExcelRange,
  readExcelJson,
} from '@/tools/microsoft_excel/shared'
import type { ExcelNamedRangeParams, ExcelRangeResponse } from '@/tools/microsoft_excel/types'
import { trimTrailingEmptyRowsAndColumns } from '@/tools/microsoft_excel/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const getNamedRangeTool: ToolConfig<ExcelNamedRangeParams, ExcelRangeResponse> = {
  id: 'microsoft_excel_get_named_range',
  name: 'Microsoft Excel Get Named Range',
  description:
    'Read the cells a workbook name refers to in a Microsoft Excel workbook. Fails when the name is not a range.',
  version: '1.0.0',
  effect: 'read',
  oauth: { required: true, provider: 'microsoft-excel' },
  errorExtractor: ErrorExtractorId.MICROSOFT_EXCEL_ERRORS,
  params: {
    ...EXCEL_WORKBOOK_PARAMS,
    name: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Workbook-scoped name of a range, as returned by List Named Items.',
    },
  },
  request: {
    url: (params) =>
      `${excelWorkbookUrl(params)}/names/${safeUrlPathSegment(params.name, 'name')}/range`,
    method: 'GET',
    headers: excelHeaders,
    retry: EXCEL_RETRY_CONFIG,
  },
  transformResponse: async (response) => {
    const data = await readExcelJson(response)
    const range = mapExcelRange(data)
    return {
      success: true,
      output: {
        ...range,
        values: trimTrailingEmptyRowsAndColumns(range.values),
        range: toStringOrNull(data.address),
      },
    }
  },
  outputs: {
    ...EXCEL_RANGE_OUTPUTS,
    range: { type: 'string', nullable: true, description: 'Address of the named range.' },
    values: {
      ...EXCEL_VALUES_OUTPUT,
      description: 'Cell values, with trailing empty rows and columns removed.',
    },
  },
}
