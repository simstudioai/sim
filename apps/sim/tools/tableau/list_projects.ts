import type { TableauListProjectsParams, TableauListProjectsResponse } from '@/tools/tableau/types'
import {
  mapProject,
  PROJECT_PROPERTIES,
  TABLEAU_FILTER_SORT_PARAMS,
  TABLEAU_PAGE_PARAMS,
  tableauFilterSortQuery,
  tableauListTool,
  tableauPageQuery,
  tableauSiteUrl,
} from '@/tools/tableau/utils'

export const tableauListProjectsTool = tableauListTool<
  TableauListProjectsParams,
  TableauListProjectsResponse
>({
  id: 'tableau_list_projects',
  name: 'Tableau List Projects',
  description: 'List the projects on the Tableau site, one page at a time',
  params: {
    ...TABLEAU_FILTER_SORT_PARAMS,
    ...TABLEAU_PAGE_PARAMS,
  },
  url: (params) =>
    tableauSiteUrl(params, '/projects', {
      ...tableauPageQuery(params),
      ...tableauFilterSortQuery(params),
    }),
  results: {
    output: 'projects',
    collection: 'projects',
    item: 'project',
    map: mapProject,
    description: 'Projects on this page',
    properties: PROJECT_PROPERTIES,
  },
})
