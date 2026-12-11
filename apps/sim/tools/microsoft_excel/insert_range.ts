import { toStringOrNull } from '@sim/utils/coerce'
import { ErrorExtractorId } from '@/tools/error-extractors'
import {
  EXCEL_RANGE_OUTPUTS,
  EXCEL_SHEET_PARAM,
  EXCEL_WORKBOOK_PARAMS,
  excelHeaders,
  mapExcelRange,
  readExcelJson,
} from '@/tools/microsoft_excel/shared'
import type { ExcelRangeResponse, ExcelShiftRangeParams } from '@/tools/microsoft_excel/types'
import { buildWorksheetRangeUrl, getItemBasePath } from '@/tools/microsoft_excel/utils'
import type { ToolConfig } from '@/tools/types'

export const insertRangeTool: ToolConfig<ExcelShiftRangeParams, ExcelRangeResponse> = {
  id: 'microsoft_excel_insert_range',
  name: 'Microsoft Excel Insert Range',
  description:
    'Insert blank cells into a worksheet in a Microsoft Excel workbook, shifting existing cells down or right.',
  version: '1.0.0',
  effect: 'write',
  oauth: { required: true, provider: 'microsoft-excel' },
  errorExtractor: ErrorExtractorId.MICROSOFT_EXCEL_ERRORS,
  params: {
    ...EXCEL_WORKBOOK_PARAMS,
    sheetName: EXCEL_SHEET_PARAM,
    range: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description:
        'Cells to insert, such as "A2:D2" for part of a row, "3:5" for whole rows, or "B:B" for a whole column.',
    },
    shift: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Down moves existing cells down; Right moves them right.',
    },
  },
  request: {
    url: (params) =>
      `${buildWorksheetRangeUrl(getItemBasePath(params.spreadsheetId, params.driveId), params.range, params.sheetName)}/insert`,
    method: 'POST',
    headers: excelHeaders,
    body: (params) => {
      if (params.shift !== 'Down' && params.shift !== 'Right')
        throw new Error('Shift must be Down or Right')
      return { shift: params.shift }
    },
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
    range: { type: 'string', nullable: true, description: 'Address of the inserted cells.' },
  },
}
