import { toRecord } from '@sim/utils/object'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { TableauGetViewParams, TableauGetViewResponse } from '@/tools/tableau/types'
import {
  mapView,
  readTableauJson,
  TABLEAU_AUTH_PARAMS,
  TABLEAU_OAUTH,
  TABLEAU_READ,
  tableauId,
  tableauSiteUrl,
  tableauUsageQuery,
  VIEW_PROPERTIES,
} from '@/tools/tableau/utils'
import type { ToolConfig } from '@/tools/types'

export const tableauGetViewTool: ToolConfig<TableauGetViewParams, TableauGetViewResponse> = {
  id: 'tableau_get_view',
  name: 'Tableau Get View',
  description: 'Get a Tableau view with its workbook, project, owner, and tags',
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
    includeUsageStatistics: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Also return how many times the view was seen',
    },
  },
  request: {
    ...TABLEAU_READ,
    url: (params) =>
      tableauSiteUrl(
        params,
        `/views/${tableauId(params.viewId, 'View ID')}`,
        tableauUsageQuery(params)
      ),
  },
  transformResponse: async (response) => {
    const view = toRecord((await readTableauJson(response)).view)
    return { success: true, output: { view: mapView(view) } }
  },
  outputs: {
    view: { type: 'object', description: 'The view', properties: VIEW_PROPERTIES },
  },
}
