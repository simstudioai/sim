import { AUTODESK_OAUTH, ensureDataManagementProjectId } from '@/tools/autodesk/shared'
import type {
  AutodeskDocsGetProjectParams,
  AutodeskDocsGetProjectResponse,
} from '@/tools/autodesk_docs/types'
import {
  AUTODESK_DOCS_BASE_PARAMS,
  dataManagementHeaders,
  dataManagementUrl,
  HUB_ID_PARAM,
  mapProject,
  PROJECT_ID_PARAM,
  PROJECT_OUTPUT_PROPERTIES,
  resourceOf,
} from '@/tools/autodesk_docs/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig } from '@/tools/types'

export const autodeskDocsGetProjectTool: ToolConfig<
  AutodeskDocsGetProjectParams,
  AutodeskDocsGetProjectResponse
> = {
  id: 'autodesk_docs_get_project',
  name: 'Autodesk Docs Get Project',
  description: 'Get one Autodesk project by ID, including its root folder and project type.',
  version: '1.0.0',
  effect: 'read',
  oauth: AUTODESK_OAUTH,
  errorExtractor: ErrorExtractorId.AUTODESK_ERRORS,
  params: { ...AUTODESK_DOCS_BASE_PARAMS, hubId: HUB_ID_PARAM, projectId: PROJECT_ID_PARAM },
  request: {
    url: (params) =>
      dataManagementUrl(
        `/project/v1/hubs/${encodeURIComponent(ensureDataManagementProjectId(params.hubId))}/projects/${encodeURIComponent(ensureDataManagementProjectId(params.projectId))}`
      ),
    method: 'GET',
    headers: (params) => dataManagementHeaders(params),
  },
  transformResponse: async (response) => {
    const body: unknown = await response.json()
    return { success: true, output: { project: mapProject(resourceOf(body)) } }
  },
  outputs: {
    project: { type: 'json', description: 'The project', properties: PROJECT_OUTPUT_PROPERTIES },
  },
}
