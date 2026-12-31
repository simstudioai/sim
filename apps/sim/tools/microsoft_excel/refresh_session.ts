import { ErrorExtractorId } from '@/tools/error-extractors'
import {
  assertExcelSuccess,
  EXCEL_WORKBOOK_PARAMS,
  excelHeaders,
  excelWorkbookUrl,
} from '@/tools/microsoft_excel/shared'
import type { ExcelRefreshSessionResponse, ExcelSessionParams } from '@/tools/microsoft_excel/types'
import type { ToolConfig } from '@/tools/types'
export const refreshSessionTool: ToolConfig<ExcelSessionParams, ExcelRefreshSessionResponse> = {
  id: 'microsoft_excel_refresh_session',
  name: 'Microsoft Excel Refresh Session',
  description:
    'Keep a Microsoft Excel workbook session alive. Refresh before it has been idle about 5 minutes (about 7 minutes when changes are not saved); an expired session cannot be refreshed, so create a new one.',
  version: '1.0.0',
  effect: 'write',
  oauth: { required: true, provider: 'microsoft-excel' },
  errorExtractor: ErrorExtractorId.MICROSOFT_EXCEL_ERRORS,
  params: {
    ...EXCEL_WORKBOOK_PARAMS,
    sessionId: { ...EXCEL_WORKBOOK_PARAMS.sessionId, required: true },
  },
  request: {
    url: (params) => {
      if (!params.sessionId?.trim()) throw new Error('Session ID is required')
      return `${excelWorkbookUrl(params)}/refreshSession`
    },
    method: 'POST',
    headers: excelHeaders,
  },
  transformResponse: async (response) => {
    await assertExcelSuccess(response)
    return { success: true, output: { refreshed: true } }
  },
  outputs: {
    refreshed: { type: 'boolean', description: 'Whether the workbook session was refreshed.' },
  },
}
