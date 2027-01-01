import type {
  TableauListWorkbookViewsParams,
  TableauListWorkbookViewsResponse,
} from '@/tools/tableau/types'
import {
  mapView,
  tableauId,
  tableauListTool,
  tableauSiteUrl,
  tableauUsageQuery,
  VIEW_PROPERTIES,
} from '@/tools/tableau/utils'

export const tableauListWorkbookViewsTool = tableauListTool<
  TableauListWorkbookViewsParams,
  TableauListWorkbookViewsResponse
>({
  id: 'tableau_list_workbook_views',
  name: 'Tableau List Workbook Views',
  description: 'List the views (sheets and dashboards) in a Tableau workbook',
  params: {
    workbookId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Workbook ID, from List Workbooks',
    },
    includeUsageStatistics: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Also return how many times each view was seen',
    },
  },
  url: (params) =>
    tableauSiteUrl(
      params,
      `/workbooks/${tableauId(params.workbookId, 'Workbook ID')}/views`,
      tableauUsageQuery(params)
    ),
  results: {
    output: 'views',
    collection: 'views',
    item: 'view',
    map: (view, params) =>
      mapView({ ...view, workbook: view.workbook ?? { id: params?.workbookId } }),
    description: 'Views in the workbook',
    properties: VIEW_PROPERTIES,
  },
  paged: false,
})
