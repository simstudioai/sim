import type { TableauListGroupUsersParams, TableauListUsersResponse } from '@/tools/tableau/types'
import {
  mapUser,
  TABLEAU_PAGE_PARAMS,
  tableauId,
  tableauListTool,
  tableauPageQuery,
  tableauSiteUrl,
  USER_PROPERTIES,
} from '@/tools/tableau/utils'

export const tableauListGroupUsersTool = tableauListTool<
  TableauListGroupUsersParams,
  TableauListUsersResponse
>({
  id: 'tableau_list_group_users',
  name: 'Tableau List Group Users',
  description:
    'List the users in a Tableau group, one page at a time. Needs a site or server administrator',
  params: {
    groupId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Group ID, from List Groups',
    },
    ...TABLEAU_PAGE_PARAMS,
  },
  url: (params) =>
    tableauSiteUrl(
      params,
      `/groups/${tableauId(params.groupId, 'Group ID')}/users`,
      tableauPageQuery(params)
    ),
  results: {
    output: 'users',
    collection: 'users',
    item: 'user',
    map: mapUser,
    description: 'Users in the group on this page',
    properties: USER_PROPERTIES,
  },
})
