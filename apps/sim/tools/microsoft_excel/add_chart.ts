import { toNumberOrNull, toStringOrNull } from '@sim/utils/coerce'
import { ErrorExtractorId } from '@/tools/error-extractors'
import {
  EXCEL_SHEET_PARAM,
  EXCEL_WORKBOOK_PARAMS,
  excelHeaders,
  excelWorksheetUrl,
  readExcelJson,
} from '@/tools/microsoft_excel/shared'
import type { ExcelAddChartParams, ExcelChartResponse } from '@/tools/microsoft_excel/types'
import type { ToolConfig } from '@/tools/types'

export const addChartTool: ToolConfig<ExcelAddChartParams, ExcelChartResponse> = {
  id: 'microsoft_excel_add_chart',
  name: 'Microsoft Excel Add Chart',
  description: 'Add a chart over a cell range to a worksheet in a Microsoft Excel workbook.',
  version: '1.0.0',
  effect: 'write',
  oauth: { required: true, provider: 'microsoft-excel' },
  errorExtractor: ErrorExtractorId.MICROSOFT_EXCEL_ERRORS,
  params: {
    ...EXCEL_WORKBOOK_PARAMS,
    sheetName: EXCEL_SHEET_PARAM,
    chartType: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description:
        'Excel chart type, such as ColumnClustered, ColumnStacked, BarClustered, Line, LineMarkers, Pie, Doughnut, Area, or XYScatter.',
    },
    sourceData: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Cell range holding the chart data, such as "A1:C10".',
    },
    seriesBy: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'How data forms series: Auto (default), Columns, or Rows.',
    },
  },
  request: {
    url: (params) => `${excelWorksheetUrl(params)}/charts/add`,
    method: 'POST',
    headers: excelHeaders,
    body: (params) => {
      const type = params.chartType?.trim()
      const sourceData = params.sourceData?.trim()
      if (!type) throw new Error('Chart type is required')
      if (!sourceData) throw new Error('Source data range is required')
      const seriesBy = params.seriesBy?.trim() || 'Auto'
      if (!['Auto', 'Columns', 'Rows'].includes(seriesBy))
        throw new Error('seriesBy must be Auto, Columns, or Rows')
      return { type, sourceData, seriesBy }
    },
  },
  transformResponse: async (response) => {
    const data = await readExcelJson(response)
    return {
      success: true,
      output: {
        chart: {
          id: toStringOrNull(data.id),
          name: toStringOrNull(data.name),
          height: toNumberOrNull(data.height),
          width: toNumberOrNull(data.width),
          left: toNumberOrNull(data.left),
          top: toNumberOrNull(data.top),
        },
      },
    }
  },
  outputs: {
    chart: {
      type: 'object',
      description: 'Created chart.',
      properties: {
        id: { type: 'string', description: 'Chart identifier.', nullable: true },
        name: {
          type: 'string',
          description: 'Chart name; pass it to Get Chart Image.',
          nullable: true,
        },
        height: { type: 'number', description: 'Height in points.', nullable: true },
        width: { type: 'number', description: 'Width in points.', nullable: true },
        left: {
          type: 'number',
          description: 'Distance from the sheet’s left edge in points.',
          nullable: true,
        },
        top: {
          type: 'number',
          description: 'Distance from the sheet’s top edge in points.',
          nullable: true,
        },
      },
    },
  },
}
