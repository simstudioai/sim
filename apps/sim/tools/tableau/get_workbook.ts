import { toRecord } from '@sim/utils/object'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { TableauGetWorkbookResponse, TableauWorkbookParams } from '@/tools/tableau/types'
import {
  mapView,
  mapWorkbook,
  readTableauJson,
  TABLEAU_AUTH_PARAMS,
  TABLEAU_OAUTH,
  TABLEAU_READ,
  tableauId,
  tableauItems,
  tableauSiteUrl,
  VIEW_PROPERTIES,
  WORKBOOK_PROPERTIES,
} from '@/tools/tableau/utils'
import type { ToolConfig } from '@/tools/types'

export const tableauGetWorkbookTool: ToolConfig<TableauWorkbookParams, TableauGetWorkbookResponse> =
  {
    id: 'tableau_get_workbook',
    name: 'Tableau Get Workbook',
    description: 'Get a Tableau workbook with its project, owner, tags, and views',
    version: '1.0.0',
    effect: 'read',
    errorExtractor: ErrorExtractorId.TABLEAU_ERRORS,
    oauth: TABLEAU_OAUTH,
    params: {
      ...TABLEAU_AUTH_PARAMS,
      workbookId: {
        type: 'string',
        required: true,
        visibility: 'user-or-llm',
        description: 'Workbook ID, from List Workbooks',
      },
    },
    request: {
      ...TABLEAU_READ,
      url: (params) =>
        tableauSiteUrl(params, `/workbooks/${tableauId(params.workbookId, 'Workbook ID')}`),
    },
    transformResponse: async (response) => {
      const workbook = toRecord((await readTableauJson(response)).workbook)
      return {
        success: true,
        output: {
          workbook: mapWorkbook(workbook),
          views: tableauItems(workbook.views, 'view').map((view) =>
            mapView({
              ...view,
              workbook: view.workbook ?? { id: workbook.id },
              owner: view.owner ?? workbook.owner,
              project: view.project ?? workbook.project,
            })
          ),
        },
      }
    },
    outputs: {
      workbook: { type: 'object', description: 'The workbook', properties: WORKBOOK_PROPERTIES },
      views: {
        type: 'array',
        description: 'Views in the workbook',
        items: { type: 'object', properties: VIEW_PROPERTIES },
      },
    },
  }
