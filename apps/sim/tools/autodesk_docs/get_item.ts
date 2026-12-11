import { AUTODESK_OAUTH } from '@/tools/autodesk/shared'
import type {
  AutodeskDocsGetItemParams,
  AutodeskDocsGetItemResponse,
} from '@/tools/autodesk_docs/types'
import {
  AUTODESK_DOCS_BASE_PARAMS,
  dataManagementHeaders,
  dataManagementUrl,
  ITEM_ID_PARAM,
  ITEM_OUTPUT_PROPERTIES,
  includedOf,
  mapItem,
  PROJECT_ID_PARAM,
  projectPath,
  resourceOf,
  urnSegment,
} from '@/tools/autodesk_docs/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig } from '@/tools/types'

export const autodeskDocsGetItemTool: ToolConfig<
  AutodeskDocsGetItemParams,
  AutodeskDocsGetItemResponse
> = {
  id: 'autodesk_docs_get_item',
  name: 'Autodesk Docs Get Item',
  description: 'Get a file (item) in an Autodesk project with its latest version.',
  version: '1.0.0',
  effect: 'read',
  oauth: AUTODESK_OAUTH,
  errorExtractor: ErrorExtractorId.AUTODESK_ERRORS,
  params: {
    ...AUTODESK_DOCS_BASE_PARAMS,
    projectId: PROJECT_ID_PARAM,
    itemId: ITEM_ID_PARAM,
    includePathInProject: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Also return the item path within the project (ACC / BIM 360)',
    },
  },
  request: {
    url: (params) =>
      dataManagementUrl(
        `${projectPath(params.projectId)}/items/${urnSegment(params.itemId, 'itemId')}`,
        { includePathInProject: params.includePathInProject ? true : undefined }
      ),
    method: 'GET',
    headers: (params) => dataManagementHeaders(params),
  },
  transformResponse: async (response) => {
    const body: unknown = await response.json()
    return { success: true, output: { item: mapItem(resourceOf(body), includedOf(body)) } }
  },
  outputs: {
    item: {
      type: 'json',
      description: 'The item, with its latest version in tipVersion',
      properties: ITEM_OUTPUT_PROPERTIES,
    },
  },
}
