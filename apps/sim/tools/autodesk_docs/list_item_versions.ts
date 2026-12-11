import { AUTODESK_OAUTH } from '@/tools/autodesk/shared'
import type {
  AutodeskDocsListItemVersionsParams,
  AutodeskDocsListItemVersionsResponse,
} from '@/tools/autodesk_docs/types'
import {
  AUTODESK_DOCS_BASE_PARAMS,
  buildFilterQuery,
  dataManagementHeaders,
  dataManagementUrl,
  filtersParam,
  ITEM_ID_PARAM,
  mapVersion,
  PAGE_LIMIT_PARAM,
  PAGE_NUMBER_PARAM,
  PAGE_OUTPUTS,
  PROJECT_ID_PARAM,
  pageOutput,
  pageQuery,
  projectPath,
  resourcesOf,
  urnSegment,
  VERSION_OUTPUT_PROPERTIES,
} from '@/tools/autodesk_docs/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig } from '@/tools/types'

export const autodeskDocsListItemVersionsTool: ToolConfig<
  AutodeskDocsListItemVersionsParams,
  AutodeskDocsListItemVersionsResponse
> = {
  id: 'autodesk_docs_list_item_versions',
  name: 'Autodesk Docs List Item Versions',
  description: 'List every version of a file (item), newest first.',
  version: '1.0.0',
  effect: 'read',
  oauth: AUTODESK_OAUTH,
  errorExtractor: ErrorExtractorId.AUTODESK_ERRORS,
  params: {
    ...AUTODESK_DOCS_BASE_PARAMS,
    projectId: PROJECT_ID_PARAM,
    itemId: ITEM_ID_PARAM,
    filters: filtersParam('{"versionNumber": [1, 2]}'),
    pageNumber: PAGE_NUMBER_PARAM,
    pageLimit: PAGE_LIMIT_PARAM,
  },
  request: {
    url: (params) =>
      dataManagementUrl(
        `${projectPath(params.projectId)}/items/${urnSegment(params.itemId, 'itemId')}/versions`,
        { ...buildFilterQuery(params.filters), ...pageQuery(params) }
      ),
    method: 'GET',
    headers: (params) => dataManagementHeaders(params),
  },
  transformResponse: async (response, params) => {
    const body: unknown = await response.json()
    return {
      success: true,
      output: {
        versions: resourcesOf(body).map(mapVersion),
        ...pageOutput(body, params?.pageNumber),
      },
    }
  },
  outputs: {
    versions: {
      type: 'array',
      description: 'Versions of the item',
      items: { type: 'object', properties: VERSION_OUTPUT_PROPERTIES },
    },
    ...PAGE_OUTPUTS,
  },
}
