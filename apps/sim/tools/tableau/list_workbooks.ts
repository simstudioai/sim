import type {
  TableauListWorkbooksParams,
  TableauListWorkbooksResponse,
} from '@/tools/tableau/types'
import {
  mapWorkbook,
  TABLEAU_FILTER_SORT_PARAMS,
  TABLEAU_PAGE_PARAMS,
  tableauFilterSortQuery,
  tableauListTool,
  tableauPageQuery,
  tableauSiteUrl,
  WORKBOOK_PROPERTIES,
} from '@/tools/tableau/utils'

export const tableauListWorkbooksTool = tableauListTool<
  TableauListWorkbooksParams,
  TableauListWorkbooksResponse
>({
  id: 'tableau_list_workbooks',
  name: 'Tableau List Workbooks',
  description:
    'List the workbooks on the Tableau site that the signed-in user can see, one page at a time',
  params: {
    ...TABLEAU_FILTER_SORT_PARAMS,
    ...TABLEAU_PAGE_PARAMS,
  },
  url: (params) =>
    tableauSiteUrl(params, '/workbooks', {
      ...tableauPageQuery(params),
      ...tableauFilterSortQuery(params),
    }),
  results: {
    output: 'workbooks',
    collection: 'workbooks',
    item: 'workbook',
    map: mapWorkbook,
    description: 'Workbooks on this page',
    properties: WORKBOOK_PROPERTIES,
  },
})
