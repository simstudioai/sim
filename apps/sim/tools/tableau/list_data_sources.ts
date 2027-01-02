import type {
  TableauListDataSourcesParams,
  TableauListDataSourcesResponse,
} from '@/tools/tableau/types'
import {
  DATA_SOURCE_PROPERTIES,
  mapDataSource,
  TABLEAU_FILTER_SORT_PARAMS,
  TABLEAU_PAGE_PARAMS,
  tableauFilterSortQuery,
  tableauListTool,
  tableauPageQuery,
  tableauSiteUrl,
} from '@/tools/tableau/utils'

export const tableauListDataSourcesTool = tableauListTool<
  TableauListDataSourcesParams,
  TableauListDataSourcesResponse
>({
  id: 'tableau_list_data_sources',
  name: 'Tableau List Data Sources',
  description:
    'List the published data sources on the Tableau site that the signed-in user can connect to, one page at a time',
  params: {
    ...TABLEAU_FILTER_SORT_PARAMS,
    ...TABLEAU_PAGE_PARAMS,
  },
  url: (params) =>
    tableauSiteUrl(params, '/datasources', {
      ...tableauPageQuery(params),
      ...tableauFilterSortQuery(params),
    }),
  results: {
    output: 'dataSources',
    collection: 'datasources',
    item: 'datasource',
    map: mapDataSource,
    description: 'Data sources on this page',
    properties: DATA_SOURCE_PROPERTIES,
  },
})
