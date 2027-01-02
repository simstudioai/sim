import {
  POWERBI_REPORT_PAGE_OUTPUT_PROPERTIES,
  type PowerBIGetReportParams,
  type PowerBIListReportPagesResponse,
} from '@/tools/powerbi/types'
import {
  POWERBI_ACCESS_TOKEN_PARAM,
  POWERBI_GROUP_ID_PARAM,
  POWERBI_REPORT_ID_PARAM,
  powerBICollection,
  powerBIHeaders,
  powerBIUrl,
  projectPowerBIReportPage,
  readPowerBIJson,
} from '@/tools/powerbi/utils'
import type { ToolConfig } from '@/tools/types'

export const powerbiListReportPagesTool: ToolConfig<
  PowerBIGetReportParams,
  PowerBIListReportPagesResponse
> = {
  id: 'powerbi_list_report_pages',
  name: 'Power BI List Report Pages',
  description:
    'List the pages of a Power BI report with their names, display names, and order. Page names are what Export Report takes to export specific pages.',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: 'nested-error-object',
  oauth: { required: true, provider: 'microsoft-powerbi' },
  params: {
    accessToken: POWERBI_ACCESS_TOKEN_PARAM,
    groupId: POWERBI_GROUP_ID_PARAM,
    reportId: POWERBI_REPORT_ID_PARAM,
  },
  request: {
    url: (params) => powerBIUrl(['groups', params.groupId, 'reports', params.reportId, 'pages']),
    method: 'GET',
    headers: (params) => powerBIHeaders(params.accessToken),
  },
  transformResponse: async (response, _params, context) => {
    const pages = powerBICollection(await readPowerBIJson(response, context?.signal)).map(
      projectPowerBIReportPage
    )
    return { success: true, output: { pages, pageCount: pages.length } }
  },
  outputs: {
    pages: {
      type: 'array',
      description: 'Report pages',
      items: { type: 'object', properties: POWERBI_REPORT_PAGE_OUTPUT_PROPERTIES },
    },
    pageCount: { type: 'number', description: 'Number of pages returned' },
  },
}
