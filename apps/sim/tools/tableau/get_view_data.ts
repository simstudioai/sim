import { ErrorExtractorId } from '@/tools/error-extractors'
import type { TableauGetViewDataParams, TableauGetViewDataResponse } from '@/tools/tableau/types'
import {
  TABLEAU_AUTH_PARAMS,
  TABLEAU_OAUTH,
  TABLEAU_READ,
  TABLEAU_VIEW_FILTERS_PARAM,
  tableauHeaders,
  tableauId,
  tableauSiteUrl,
  tableauViewFilterQuery,
} from '@/tools/tableau/utils'
import type { ToolConfig } from '@/tools/types'

export const tableauGetViewDataTool: ToolConfig<
  TableauGetViewDataParams,
  TableauGetViewDataResponse
> = {
  id: 'tableau_get_view_data',
  name: 'Tableau Get View Data',
  description:
    "Get a Tableau view's summary data as CSV, optionally filtered by field values. For a dashboard, Tableau returns the data of its first view",
  version: '1.0.0',
  effect: 'read',
  errorExtractor: ErrorExtractorId.TABLEAU_ERRORS,
  oauth: TABLEAU_OAUTH,
  params: {
    ...TABLEAU_AUTH_PARAMS,
    viewId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'View ID, from List Views or List Workbook Views',
    },
    ...TABLEAU_VIEW_FILTERS_PARAM,
  },
  request: {
    ...TABLEAU_READ,
    url: (params) =>
      tableauSiteUrl(
        params,
        `/views/${tableauId(params.viewId, 'View ID')}/data`,
        tableauViewFilterQuery(params.viewFilters)
      ),
    headers: (params) => ({ ...tableauHeaders(params), Accept: '*/*' }),
  },
  transformResponse: async (response) => {
    return { success: true, output: { csv: await response.text() } }
  },
  outputs: {
    csv: { type: 'string', description: 'View data in CSV format, with a header row' },
  },
}
