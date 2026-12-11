import { AUTODESK_OAUTH } from '@/tools/autodesk/shared'
import type {
  AutodeskDocsListHubsParams,
  AutodeskDocsListHubsResponse,
} from '@/tools/autodesk_docs/types'
import {
  AUTODESK_DOCS_BASE_PARAMS,
  buildFilterQuery,
  dataManagementHeaders,
  dataManagementUrl,
  filtersParam,
  HUB_OUTPUT_PROPERTIES,
  mapHub,
  resourcesOf,
} from '@/tools/autodesk_docs/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig } from '@/tools/types'

export const autodeskDocsListHubsTool: ToolConfig<
  AutodeskDocsListHubsParams,
  AutodeskDocsListHubsResponse
> = {
  id: 'autodesk_docs_list_hubs',
  name: 'Autodesk Docs List Hubs',
  description:
    'List the Autodesk hubs (ACC and BIM 360 accounts, Fusion Team hubs) the connection can access, with the region each is stored in.',
  version: '1.0.0',
  effect: 'read',
  oauth: AUTODESK_OAUTH,
  errorExtractor: ErrorExtractorId.AUTODESK_ERRORS,
  params: {
    ...AUTODESK_DOCS_BASE_PARAMS,
    filters: filtersParam(
      '{"name": "Main Account", "extension.type": "hubs:autodesk.bim360:Account"}'
    ),
  },
  request: {
    url: (params) => dataManagementUrl('/project/v1/hubs', buildFilterQuery(params.filters)),
    method: 'GET',
    headers: (params) => dataManagementHeaders(params),
  },
  transformResponse: async (response) => {
    const body: unknown = await response.json()
    return { success: true, output: { hubs: resourcesOf(body).map(mapHub) } }
  },
  outputs: {
    hubs: {
      type: 'array',
      description: 'Hubs the connection can access',
      items: { type: 'object', properties: HUB_OUTPUT_PROPERTIES },
    },
  },
}
