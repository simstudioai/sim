import { AUTODESK_OAUTH } from '@/tools/autodesk/shared'
import type {
  AutodeskDocsGetItemParentParams,
  AutodeskDocsGetItemParentResponse,
} from '@/tools/autodesk_docs/types'
import {
  AUTODESK_DOCS_BASE_PARAMS,
  dataManagementHeaders,
  dataManagementUrl,
  FOLDER_OUTPUT_PROPERTIES,
  ITEM_ID_PARAM,
  mapFolder,
  PROJECT_ID_PARAM,
  projectPath,
  resourceOf,
  urnSegment,
} from '@/tools/autodesk_docs/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig } from '@/tools/types'

export const autodeskDocsGetItemParentTool: ToolConfig<
  AutodeskDocsGetItemParentParams,
  AutodeskDocsGetItemParentResponse
> = {
  id: 'autodesk_docs_get_item_parent',
  name: 'Autodesk Docs Get Item Parent',
  description: 'Get the folder that contains a file (item), e.g. to navigate up from a search hit.',
  version: '1.0.0',
  effect: 'read',
  oauth: AUTODESK_OAUTH,
  errorExtractor: ErrorExtractorId.AUTODESK_ERRORS,
  params: {
    ...AUTODESK_DOCS_BASE_PARAMS,
    projectId: PROJECT_ID_PARAM,
    itemId: ITEM_ID_PARAM,
  },
  request: {
    url: (params) =>
      dataManagementUrl(
        `${projectPath(params.projectId)}/items/${urnSegment(params.itemId, 'itemId')}/parent`
      ),
    method: 'GET',
    headers: (params) => dataManagementHeaders(params),
  },
  transformResponse: async (response) => {
    const body: unknown = await response.json()
    return { success: true, output: { folder: mapFolder(resourceOf(body)) } }
  },
  outputs: {
    folder: {
      type: 'json',
      description: 'The folder containing the item',
      properties: FOLDER_OUTPUT_PROPERTIES,
    },
  },
}
