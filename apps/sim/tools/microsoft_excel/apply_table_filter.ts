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
  ExcelApplyTableFilterParams,
  ExcelApplyTableFilterResponse,
} from '@/tools/microsoft_excel/types'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

const RANKED_FILTERS = ['TopItems', 'TopPercent', 'BottomItems', 'BottomPercent']

/** A model or stored workflow can send a numeric criterion, such as 10 for Top Items. */
function criterionText(value: unknown): string | undefined {
  return value === undefined || value === null ? undefined : String(value).trim()
}

/** Builds workbookFilterCriteria for the supported filterOn kinds, rejecting incomplete criteria. */
function buildFilterCriteria(params: ExcelApplyTableFilterParams): Record<string, unknown> {
  const filterOn = params.filterOn
  const criterion1 = criterionText(params.criterion1)
  const criterion2 = criterionText(params.criterion2)
  if (filterOn === 'Values') {
    let values: unknown = params.filterValues
    if (typeof values === 'string') {
      try {
        values = values.trim() ? JSON.parse(values) : undefined
      } catch {
        throw new Error(
          'Values filters need a JSON array of values to keep, such as ["East","West"]'
        )
      }
    }
    if (!Array.isArray(values) || values.length === 0 || values.length > 10000)
      throw new Error('Values filters need between 1 and 10000 values to keep')
    return { filterOn, values: values.map((value) => String(value)) }
  }
  if (filterOn === 'Custom') {
    if (!criterion1) throw new Error('Custom filters need criterion1 (e.g., ">50" or "=*east*")')
    if (!criterion2) return { filterOn, criterion1 }
    const operator = params.operator ?? 'And'
    if (operator !== 'And' && operator !== 'Or') throw new Error('Operator must be And or Or')
    return { filterOn, criterion1, operator, criterion2 }
  }
  if (RANKED_FILTERS.includes(filterOn)) {
    const count = Number(criterion1)
    if (!criterion1 || !Number.isSafeInteger(count) || count < 1)
      throw new Error(`${filterOn} filters need criterion1 as a positive whole number`)
    return { filterOn, criterion1: String(count) }
  }
  throw new Error(
    'filterOn must be Values, Custom, TopItems, TopPercent, BottomItems, or BottomPercent'
  )
}

export const applyTableFilterTool: ToolConfig<
  ExcelApplyTableFilterParams,
  ExcelApplyTableFilterResponse
> = {
  id: 'microsoft_excel_apply_table_filter',
  name: 'Microsoft Excel Apply Table Filter',
  description:
    'Filter a table column in a Microsoft Excel workbook, replacing any filter already on that column.',
  version: '1.0.0',
  effect: 'write',
  oauth: { required: true, provider: 'microsoft-excel' },
  errorExtractor: ErrorExtractorId.MICROSOFT_EXCEL_ERRORS,
  params: {
    ...EXCEL_WORKBOOK_PARAMS,
    tableName: EXCEL_TABLE_PARAM,
    columnName: EXCEL_COLUMN_PARAM,
    filterOn: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description:
        'Values keeps rows whose cell matches one of filterValues; Custom compares with criterion1 and optional criterion2; TopItems, TopPercent, BottomItems, and BottomPercent keep the top or bottom criterion1 items or percent.',
    },
    filterValues: {
      type: 'array',
      items: { type: 'string' },
      required: false,
      visibility: 'user-or-llm',
      description: 'For Values: the cell values to keep, as displayed (e.g., ["East", "West"]).',
    },
    criterion1: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'For Custom: a comparison such as ">50", "<>Closed", or "=*east*". For Top/Bottom filters: the number of items or the percent.',
    },
    criterion2: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'For Custom: an optional second comparison combined with criterion1.',
    },
    operator: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'For Custom with criterion2: And (default) or Or.',
    },
  },
  request: {
    url: (params) =>
      `${excelTableUrl(params)}/columns/${safeUrlPathSegment(params.columnName, 'columnName')}/filter/apply`,
    method: 'POST',
    headers: excelHeaders,
    body: (params) => ({ criteria: buildFilterCriteria(params) }),
  },
  transformResponse: async (response) => {
    await assertExcelSuccess(response)
    return { success: true, output: { applied: true } }
  },
  outputs: { applied: { type: 'boolean', description: 'Whether the filter was applied.' } },
}
