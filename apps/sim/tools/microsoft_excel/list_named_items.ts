import { toBooleanOrNull, toStringOrNull } from '@sim/utils/coerce'
import { toRecord } from '@sim/utils/object'
import { ErrorExtractorId } from '@/tools/error-extractors'
import {
  EXCEL_RETRY_CONFIG,
  EXCEL_WORKBOOK_PARAMS,
  excelHeaders,
  excelWorkbookUrl,
  readExcelJson,
} from '@/tools/microsoft_excel/shared'
import type {
  ExcelNamedItem,
  ExcelNamedItemsResponse,
  ExcelWorkbookParams,
} from '@/tools/microsoft_excel/types'
import type { ToolConfig } from '@/tools/types'

/** Graph documents `value` as a formula string but its JSON schema allows any value, so non-strings are serialized. */
function mapNamedItem(item: unknown): ExcelNamedItem {
  const data = toRecord(item)
  const value = data.value
  return {
    name: toStringOrNull(data.name),
    type: toStringOrNull(data.type),
    value:
      typeof value === 'string'
        ? value
        : value === undefined || value === null
          ? null
          : JSON.stringify(value),
    visible: toBooleanOrNull(data.visible),
    comment: toStringOrNull(data.comment),
    scope: toStringOrNull(data.scope),
  }
}

export const listNamedItemsTool: ToolConfig<ExcelWorkbookParams, ExcelNamedItemsResponse> = {
  id: 'microsoft_excel_list_named_items',
  name: 'Microsoft Excel List Named Items',
  description:
    'List the workbook-scoped names (named ranges and constants) defined in a Microsoft Excel workbook.',
  version: '1.0.0',
  effect: 'read',
  oauth: { required: true, provider: 'microsoft-excel' },
  errorExtractor: ErrorExtractorId.MICROSOFT_EXCEL_ERRORS,
  params: { ...EXCEL_WORKBOOK_PARAMS },
  request: {
    url: (params) => `${excelWorkbookUrl(params)}/names`,
    method: 'GET',
    headers: excelHeaders,
    retry: EXCEL_RETRY_CONFIG,
  },
  transformResponse: async (response) => {
    const data = await readExcelJson(response)
    if (!Array.isArray(data.value))
      throw new Error('Microsoft Graph returned an invalid collection')
    const names = data.value.map(mapNamedItem)
    return { success: true, output: { names, count: names.length } }
  },
  outputs: {
    names: {
      type: 'array',
      description: 'Named items in the workbook.',
      items: {
        type: 'object',
        description: 'Named item.',
        properties: {
          name: { type: 'string', description: 'Name.', nullable: true },
          type: {
            type: 'string',
            description: 'String, Integer, Double, Boolean, or Range.',
            nullable: true,
          },
          value: {
            type: 'string',
            description: 'Formula the name refers to (e.g., "=Sheet1!$B$2:$H$12" or "=4.75").',
            nullable: true,
          },
          visible: { type: 'boolean', description: 'Whether the name is visible.', nullable: true },
          comment: { type: 'string', description: 'Comment on the name.', nullable: true },
          scope: {
            type: 'string',
            description: 'Whether the name is scoped to the workbook or a worksheet.',
            nullable: true,
          },
        },
      },
    },
    count: { type: 'number', description: 'Number of named items returned.' },
  },
}
