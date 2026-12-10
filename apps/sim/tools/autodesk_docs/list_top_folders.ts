import { AUTODESK_OAUTH, ensureDataManagementProjectId } from '@/tools/autodesk/shared'
import type {
  AutodeskDocsListTopFoldersParams,
  AutodeskDocsListTopFoldersResponse,
} from '@/tools/autodesk_docs/types'
import {
  AUTODESK_DOCS_BASE_PARAMS,
  dataManagementHeaders,
  dataManagementUrl,
  FOLDER_OUTPUT_PROPERTIES,
  HUB_ID_PARAM,
  mapFolder,
  PROJECT_ID_PARAM,
  resourcesOf,
} from '@/tools/autodesk_docs/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig } from '@/tools/types'

export const autodeskDocsListTopFoldersTool: ToolConfig<
  AutodeskDocsListTopFoldersParams,
  AutodeskDocsListTopFoldersResponse
> = {
  id: 'autodesk_docs_list_top_folders',
  name: 'Autodesk Docs List Top Folders',
  description:
    'List the top-level folders of a project that the connection can read, such as Project Files and Plans in ACC.',
  version: '1.0.0',
  effect: 'read',
  oauth: AUTODESK_OAUTH,
  errorExtractor: ErrorExtractorId.AUTODESK_ERRORS,
  params: {
    ...AUTODESK_DOCS_BASE_PARAMS,
    hubId: HUB_ID_PARAM,
    projectId: PROJECT_ID_PARAM,
    excludeDeleted: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Leave out deleted folders (ACC / BIM 360, applies only with a user connection or a User ID)',
    },
    projectFilesOnly: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Return only Project Files folders (ACC / BIM 360, applies only with a user connection or a User ID)',
    },
  },
  request: {
    url: (params) =>
      dataManagementUrl(
        `/project/v1/hubs/${encodeURIComponent(ensureDataManagementProjectId(params.hubId))}/projects/${encodeURIComponent(ensureDataManagementProjectId(params.projectId))}/topFolders`,
        {
          excludeDeleted: params.excludeDeleted ? true : undefined,
          projectFilesOnly: params.projectFilesOnly ? true : undefined,
        }
      ),
    method: 'GET',
    headers: (params) => dataManagementHeaders(params),
  },
  transformResponse: async (response) => {
    const body: unknown = await response.json()
    return { success: true, output: { folders: resourcesOf(body).map(mapFolder) } }
  },
  outputs: {
    folders: {
      type: 'array',
      description: 'Top-level folders',
      items: { type: 'object', properties: FOLDER_OUTPUT_PROPERTIES },
    },
  },
}
