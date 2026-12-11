import { AUTODESK_OAUTH } from '@/tools/autodesk/shared'
import type {
  AutodeskDocsGetItemTipParams,
  AutodeskDocsVersionResponse,
} from '@/tools/autodesk_docs/types'
import {
  AUTODESK_DOCS_BASE_PARAMS,
  dataManagementHeaders,
  dataManagementUrl,
  ITEM_ID_PARAM,
  mapVersion,
  PROJECT_ID_PARAM,
  projectPath,
  resourceOf,
  urnSegment,
  VERSION_OUTPUT_PROPERTIES,
} from '@/tools/autodesk_docs/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig } from '@/tools/types'

export const autodeskDocsGetItemTipTool: ToolConfig<
  AutodeskDocsGetItemTipParams,
  AutodeskDocsVersionResponse
> = {
  id: 'autodesk_docs_get_item_tip',
  name: 'Autodesk Docs Get Latest Version',
  description: 'Get the latest (tip) version of a file (item).',
  version: '1.0.0',
  effect: 'read',
  oauth: AUTODESK_OAUTH,
  errorExtractor: ErrorExtractorId.AUTODESK_ERRORS,
  params: { ...AUTODESK_DOCS_BASE_PARAMS, projectId: PROJECT_ID_PARAM, itemId: ITEM_ID_PARAM },
  request: {
    url: (params) =>
      dataManagementUrl(
        `${projectPath(params.projectId)}/items/${urnSegment(params.itemId, 'itemId')}/tip`
      ),
    method: 'GET',
    headers: (params) => dataManagementHeaders(params),
  },
  transformResponse: async (response) => {
    const body: unknown = await response.json()
    return { success: true, output: { version: mapVersion(resourceOf(body)) } }
  },
  outputs: {
    version: {
      type: 'json',
      description: 'The latest version',
      properties: VERSION_OUTPUT_PROPERTIES,
    },
  },
}
