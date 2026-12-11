import { toStringOrNull } from '@sim/utils/coerce'
import {
  CURSOR_PARAM,
  graphQlList,
  limitParam,
  num,
  optionalText,
  PAGINATION_OUTPUTS,
  pageLimit,
  paginationInput,
  requiredId,
  requireGraphQlObject,
} from '@/tools/autodesk/graphql'
import { AUTODESK_ACCESS_TOKEN_PARAM, AUTODESK_USER_OAUTH } from '@/tools/autodesk/shared'
import type {
  MfgListFoldersParams,
  MfgListFoldersResponse,
} from '@/tools/autodesk_manufacturing_data_model/types'
import {
  MFG_DATA_MODEL_GRAPHQL_URL,
  MFG_REGION_PARAM,
  mfgHeaders,
  readMfgGraphQl,
} from '@/tools/autodesk_manufacturing_data_model/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig } from '@/tools/types'

const TOP_FOLDERS_QUERY = `query GetFoldersByProject($projectId: ID!, $pagination: PaginationInput) {
  foldersByProject(projectId: $projectId, pagination: $pagination) {
    pagination { cursor pageSize }
    results { id name path objectCount lastModifiedOn }
  }
}`

const SUBFOLDERS_QUERY = `query GetFoldersByFolder($projectId: ID!, $folderId: ID!, $pagination: PaginationInput) {
  foldersByFolder(projectId: $projectId, folderId: $folderId, pagination: $pagination) {
    pagination { cursor pageSize }
    results { id name path objectCount lastModifiedOn }
  }
}`

export const autodeskManufacturingDataModelListFoldersTool: ToolConfig<
  MfgListFoldersParams,
  MfgListFoldersResponse
> = {
  id: 'autodesk_manufacturing_data_model_list_folders',
  name: 'Autodesk Manufacturing Data Model List Folders',
  description:
    "List a Fusion project's top-level folders, or the subfolders of one folder, one page at a time.",
  version: '1.0.0',
  effect: 'read',
  oauth: AUTODESK_USER_OAUTH,

  params: {
    accessToken: AUTODESK_ACCESS_TOKEN_PARAM,
    region: MFG_REGION_PARAM,
    projectId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Project ID from List Projects (urn:adsk.workspace:prod.project:...)',
    },
    folderId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        "Folder ID to list subfolders of; leave empty for the project's top-level folders",
    },
    cursor: CURSOR_PARAM,
    limit: limitParam('Folders per page'),
  },

  request: {
    url: MFG_DATA_MODEL_GRAPHQL_URL,
    method: 'POST',
    headers: mfgHeaders,
    body: (params) => {
      const projectId = requiredId(params.projectId, 'Project ID')
      const folderId = optionalText(params.folderId)
      const pagination = paginationInput(params.cursor, pageLimit(params.limit, 'limit'))
      return folderId
        ? { query: SUBFOLDERS_QUERY, variables: { projectId, folderId, pagination } }
        : { query: TOP_FOLDERS_QUERY, variables: { projectId, pagination } }
    },
  },
  errorExtractor: ErrorExtractorId.AUTODESK_ERRORS,

  transformResponse: async (response, params) => {
    const { data } = await readMfgGraphQl(response)
    const byFolder = Boolean(optionalText(params?.folderId))
    const { results, nextCursor, pageSize } = graphQlList(
      requireGraphQlObject(
        data,
        byFolder ? 'foldersByFolder' : 'foldersByProject',
        byFolder ? 'Folder not found' : 'Project not found'
      )
    )
    return {
      success: true,
      output: {
        folders: results.map((folder) => ({
          id: toStringOrNull(folder.id),
          name: toStringOrNull(folder.name),
          path: toStringOrNull(folder.path),
          objectCount: num(folder.objectCount),
          lastModifiedOn: toStringOrNull(folder.lastModifiedOn),
        })),
        nextCursor,
        pageSize,
      },
    }
  },

  outputs: {
    folders: {
      type: 'array',
      description: 'Folders in this page',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Folder ID (urn:adsk.wipprod:fs.folder:...)' },
          name: { type: 'string', description: 'Folder name', nullable: true },
          path: { type: 'string', description: 'Folder path', nullable: true },
          objectCount: {
            type: 'number',
            description: 'Number of objects in the folder',
            nullable: true,
          },
          lastModifiedOn: { type: 'string', description: 'Last modified time', nullable: true },
        },
      },
    },
    ...PAGINATION_OUTPUTS,
  },
}
