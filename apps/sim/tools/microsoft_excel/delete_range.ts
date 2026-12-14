import { ErrorExtractorId } from '@/tools/error-extractors'
import {
  assertExcelSuccess,
  EXCEL_SHEET_PARAM,
  EXCEL_WORKBOOK_PARAMS,
  excelHeaders,
} from '@/tools/microsoft_excel/shared'
import type { ExcelDeleteRangeResponse, ExcelShiftRangeParams } from '@/tools/microsoft_excel/types'
import { buildWorksheetRangeUrl, getItemBasePath } from '@/tools/microsoft_excel/utils'
import type { ToolConfig } from '@/tools/types'

export const deleteRangeTool: ToolConfig<ExcelShiftRangeParams, ExcelDeleteRangeResponse> = {
  id: 'microsoft_excel_delete_range',
  name: 'Microsoft Excel Delete Range',
  description:
    'Delete cells from a worksheet in a Microsoft Excel workbook, shifting the remaining cells up or left.',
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
        'Cells to delete, such as "A2:D2" for part of a row, "3:5" for whole rows, or "B:B" for a whole column.',
    },
    shift: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Up moves the cells below up; Left moves the cells to the right left.',
    },
  },
  request: {
    url: (params) =>
      `${buildWorksheetRangeUrl(getItemBasePath(params.spreadsheetId, params.driveId), params.range, params.sheetName)}/delete`,
    method: 'POST',
    headers: excelHeaders,
    body: (params) => {
      if (params.shift !== 'Up' && params.shift !== 'Left')
        throw new Error('Shift must be Up or Left')
      return { shift: params.shift }
    },
  },
  transformResponse: async (response) => {
    await assertExcelSuccess(response)
    return { success: true, output: { deleted: true } }
  },
  outputs: { deleted: { type: 'boolean', description: 'Whether the cells were deleted.' } },
}
