import type { TableauListUsersParams, TableauListUsersResponse } from '@/tools/tableau/types'
import {
  mapUser,
  TABLEAU_FILTER_SORT_PARAMS,
  TABLEAU_PAGE_PARAMS,
  tableauFilterSortQuery,
  tableauListTool,
  tableauPageQuery,
  tableauSiteUrl,
  USER_PROPERTIES,
} from '@/tools/tableau/utils'

export const tableauListUsersTool = tableauListTool<
  TableauListUsersParams,
  TableauListUsersResponse
>({
  id: 'tableau_list_users',
  name: 'Tableau List Users',
  description:
    'List the users on the Tableau site with their site roles, one page at a time. Needs a site or server administrator',
  params: {
    ...TABLEAU_FILTER_SORT_PARAMS,
    ...TABLEAU_PAGE_PARAMS,
  },
  url: (params) =>
    tableauSiteUrl(params, '/users', {
      ...tableauPageQuery(params),
      ...tableauFilterSortQuery(params),
    }),
  results: {
    output: 'users',
    collection: 'users',
    item: 'user',
    map: mapUser,
    description: 'Users on this page',
    properties: USER_PROPERTIES,
  },
})
