import { AUTODESK_OAUTH } from '@/tools/autodesk/shared'
import type {
  AutodeskDocsGetVersionParams,
  AutodeskDocsVersionResponse,
} from '@/tools/autodesk_docs/types'
import {
  AUTODESK_DOCS_BASE_PARAMS,
  dataManagementHeaders,
  dataManagementUrl,
  mapVersion,
  PROJECT_ID_PARAM,
  projectPath,
  resourceOf,
  urnSegment,
  VERSION_ID_PARAM,
  VERSION_OUTPUT_PROPERTIES,
} from '@/tools/autodesk_docs/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig } from '@/tools/types'

export const autodeskDocsGetVersionTool: ToolConfig<
  AutodeskDocsGetVersionParams,
  AutodeskDocsVersionResponse
> = {
  id: 'autodesk_docs_get_version',
  name: 'Autodesk Docs Get Version',
  description:
    'Get one version of a file, including its size, storage location, and Model Derivative URN.',
  version: '1.0.0',
  effect: 'read',
  oauth: AUTODESK_OAUTH,
  errorExtractor: ErrorExtractorId.AUTODESK_ERRORS,
  params: {
    ...AUTODESK_DOCS_BASE_PARAMS,
    projectId: PROJECT_ID_PARAM,
    versionId: { ...VERSION_ID_PARAM, required: true },
  },
  request: {
    url: (params) =>
      dataManagementUrl(
        `${projectPath(params.projectId)}/versions/${urnSegment(params.versionId, 'versionId')}`
      ),
    method: 'GET',
    headers: (params) => dataManagementHeaders(params),
  },
  transformResponse: async (response) => {
    const body: unknown = await response.json()
    return { success: true, output: { version: mapVersion(resourceOf(body)) } }
  },
  outputs: {
    version: { type: 'json', description: 'The version', properties: VERSION_OUTPUT_PROPERTIES },
  },
}
