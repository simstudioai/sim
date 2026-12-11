import { AUTODESK_OAUTH, ensureDataManagementProjectId } from '@/tools/autodesk/shared'
import type {
  AutodeskDocsListProjectsParams,
  AutodeskDocsListProjectsResponse,
} from '@/tools/autodesk_docs/types'
import {
  AUTODESK_DOCS_BASE_PARAMS,
  buildFilterQuery,
  dataManagementHeaders,
  dataManagementUrl,
  filtersParam,
  HUB_ID_PARAM,
  mapProject,
  PAGE_LIMIT_PARAM,
  PAGE_NUMBER_PARAM,
  PAGE_OUTPUTS,
  PROJECT_OUTPUT_PROPERTIES,
  pageOutput,
  pageQuery,
  resourcesOf,
} from '@/tools/autodesk_docs/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig } from '@/tools/types'

export const autodeskDocsListProjectsTool: ToolConfig<
  AutodeskDocsListProjectsParams,
  AutodeskDocsListProjectsResponse
> = {
  id: 'autodesk_docs_list_projects',
  name: 'Autodesk Docs List Projects',
  description:
    'List the active projects in an Autodesk hub, with each project root folder and type (ACC or BIM 360).',
  version: '1.0.0',
  effect: 'read',
  oauth: AUTODESK_OAUTH,
  errorExtractor: ErrorExtractorId.AUTODESK_ERRORS,
  params: {
    ...AUTODESK_DOCS_BASE_PARAMS,
    hubId: HUB_ID_PARAM,
    filters: filtersParam('{"extension.type": "projects:autodesk.bim360:Project"}'),
    pageNumber: PAGE_NUMBER_PARAM,
    pageLimit: PAGE_LIMIT_PARAM,
  },
  request: {
    url: (params) =>
      dataManagementUrl(
        `/project/v1/hubs/${encodeURIComponent(ensureDataManagementProjectId(params.hubId))}/projects`,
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
        projects: resourcesOf(body).map(mapProject),
        ...pageOutput(body, params?.pageNumber),
      },
    }
  },
  outputs: {
    projects: {
      type: 'array',
      description: 'Projects in the hub',
      items: { type: 'object', properties: PROJECT_OUTPUT_PROPERTIES },
    },
    ...PAGE_OUTPUTS,
  },
}
