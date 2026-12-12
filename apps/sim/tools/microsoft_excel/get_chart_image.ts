import { isRecordLike } from '@sim/utils/object'
import { readResponseJsonWithLimit } from '@/lib/core/utils/stream-limits'
import { MAX_TOOL_RESPONSE_BODY_BYTES } from '@/lib/internal/tool-operations/response-limits'
import { ErrorExtractorId } from '@/tools/error-extractors'
import {
  assertExcelSuccess,
  EXCEL_RETRY_CONFIG,
  EXCEL_SHEET_PARAM,
  EXCEL_WORKBOOK_PARAMS,
  excelHeaders,
  excelInteger,
  excelWorksheetUrl,
} from '@/tools/microsoft_excel/shared'
import type { ExcelChartImageParams, ExcelChartImageResponse } from '@/tools/microsoft_excel/types'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

const FITTING_MODES = ['Fit', 'FitAndCenter', 'Fill']

/** Builds the image(width=,height=,fittingMode='') function call, leaving out unset arguments. */
function chartImageSegment(params: ExcelChartImageParams): string {
  const args: string[] = []
  if (params.width !== undefined && params.width !== null)
    args.push(`width=${excelInteger(params.width, 'width', 1, 10000)}`)
  if (params.height !== undefined && params.height !== null)
    args.push(`height=${excelInteger(params.height, 'height', 1, 10000)}`)
  const fittingMode = params.fittingMode?.trim()
  if (fittingMode) {
    if (!FITTING_MODES.includes(fittingMode))
      throw new Error('fittingMode must be Fit, FitAndCenter, or Fill')
    args.push(`fittingMode='${fittingMode}'`)
  }
  return args.length > 0 ? `image(${args.join(',')})` : 'image'
}

export const getChartImageTool: ToolConfig<ExcelChartImageParams, ExcelChartImageResponse> = {
  id: 'microsoft_excel_get_chart_image',
  name: 'Microsoft Excel Get Chart Image',
  description:
    'Render a chart in a Microsoft Excel workbook as a PNG image file. Requires a work or school account. Graph returns the image as base64 inside a JSON response, which is limited to 10 MiB (a PNG of about 7.5 MiB); set a smaller width and height for a larger chart.',
  version: '1.0.0',
  effect: 'read',
  oauth: { required: true, provider: 'microsoft-excel' },
  errorExtractor: ErrorExtractorId.MICROSOFT_EXCEL_ERRORS,
  params: {
    ...EXCEL_WORKBOOK_PARAMS,
    sheetName: EXCEL_SHEET_PARAM,
    chartName: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Name of the chart on the worksheet, such as "Chart 1".',
    },
    width: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Image width in pixels. Omit to use the chart’s size.',
    },
    height: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Image height in pixels. Omit to use the chart’s size.',
    },
    fittingMode: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'How to scale the chart when both width and height are set: Fit (default), FitAndCenter, or Fill.',
    },
  },
  request: {
    url: (params) =>
      `${excelWorksheetUrl(params)}/charts/${safeUrlPathSegment(params.chartName, 'chartName')}/${chartImageSegment(params)}`,
    method: 'GET',
    headers: excelHeaders,
    retry: EXCEL_RETRY_CONFIG,
  },
  transformResponse: async (response, params, context) => {
    await assertExcelSuccess(response)
    const data: unknown = await readResponseJsonWithLimit(response, {
      maxBytes: MAX_TOOL_RESPONSE_BODY_BYTES,
      label: 'Excel chart image',
      signal: context?.signal,
    })
    if (!isRecordLike(data)) throw new Error('Microsoft Graph returned an invalid response object')
    if (typeof data.value !== 'string' || !data.value)
      throw new Error('Microsoft Graph did not return a chart image')
    const chartName = params?.chartName.trim().replace(/[^\w .-]/g, '_') || 'chart'
    return {
      success: true,
      output: {
        file: {
          name: `${chartName}.png`,
          mimeType: 'image/png',
          data: data.value,
          size: Buffer.byteLength(data.value, 'base64'),
        },
      },
    }
  },
  outputs: {
    file: { type: 'file', description: 'Chart image (PNG) stored in execution files.' },
  },
}
