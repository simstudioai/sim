import type { TableauListViewsParams, TableauListViewsResponse } from '@/tools/tableau/types'
import {
  mapView,
  TABLEAU_FILTER_SORT_PARAMS,
  TABLEAU_PAGE_PARAMS,
  tableauFilterSortQuery,
  tableauListTool,
  tableauPageQuery,
  tableauSiteUrl,
  tableauUsageQuery,
  VIEW_PROPERTIES,
} from '@/tools/tableau/utils'

export const tableauListViewsTool = tableauListTool<
  TableauListViewsParams,
  TableauListViewsResponse
>({
  id: 'tableau_list_views',
  name: 'Tableau List Views',
  description:
    'List the views (sheets and dashboards) on the Tableau site that the signed-in user can see, one page at a time',
  params: {
    ...TABLEAU_FILTER_SORT_PARAMS,
    includeUsageStatistics: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Also return how many times each view was seen',
    },
    ...TABLEAU_PAGE_PARAMS,
  },
  url: (params) =>
    tableauSiteUrl(params, '/views', {
      ...tableauUsageQuery(params),
      ...tableauPageQuery(params),
      ...tableauFilterSortQuery(params),
    }),
  results: {
    output: 'views',
    collection: 'views',
    item: 'view',
    map: mapView,
    description: 'Views on this page',
    properties: VIEW_PROPERTIES,
  },
})
