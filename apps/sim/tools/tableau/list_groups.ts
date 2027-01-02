import type { TableauListGroupsParams, TableauListGroupsResponse } from '@/tools/tableau/types'
import {
  GROUP_PROPERTIES,
  mapGroup,
  TABLEAU_FILTER_SORT_PARAMS,
  TABLEAU_PAGE_PARAMS,
  tableauFilterSortQuery,
  tableauListTool,
  tableauPageQuery,
  tableauSiteUrl,
} from '@/tools/tableau/utils'

export const tableauListGroupsTool = tableauListTool<
  TableauListGroupsParams,
  TableauListGroupsResponse
>({
  id: 'tableau_list_groups',
  name: 'Tableau List Groups',
  description:
    'List the groups on the Tableau site, one page at a time. Needs a site or server administrator',
  params: {
    ...TABLEAU_FILTER_SORT_PARAMS,
    ...TABLEAU_PAGE_PARAMS,
  },
  url: (params) =>
    tableauSiteUrl(params, '/groups', {
      ...tableauPageQuery(params),
      ...tableauFilterSortQuery(params),
    }),
  results: {
    output: 'groups',
    collection: 'groups',
    item: 'group',
    map: mapGroup,
    description: 'Groups on this page',
    properties: GROUP_PROPERTIES,
  },
})
