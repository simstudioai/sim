import {
  CURSOR_PARAM,
  graphQlList,
  limitParam,
  obj,
  optionalText,
  PAGINATION_OUTPUTS,
  pageLimit,
  paginationInput,
  str,
} from '@/tools/autodesk/graphql'
import { AUTODESK_ACCESS_TOKEN_PARAM, AUTODESK_USER_OAUTH } from '@/tools/autodesk/shared'
import type {
  MfgListItemsParams,
  MfgListItemsResponse,
} from '@/tools/autodesk_manufacturing_data_model/types'
import {
  MFG_DATA_MODEL_GRAPHQL_URL,
  MFG_REGION_PARAM,
  mfgHeaders,
  readMfgGraphQl,
} from '@/tools/autodesk_manufacturing_data_model/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig } from '@/tools/types'

const ITEMS_BY_FOLDER_QUERY = `query GetItemsByFolder($hubId: ID!, $folderId: ID!, $pagination: PaginationInput) {
  itemsByFolder(hubId: $hubId, folderId: $folderId, pagination: $pagination) {
    pagination { cursor pageSize }
    results {
      __typename id name extensionType mimeType size lastModifiedOn
      ... on DesignItem { tipRootModel { id } }
    }
  }
}`

const ITEMS_BY_PROJECT_QUERY = `query GetItemsByProject($projectId: ID!, $pagination: PaginationInput) {
  itemsByProject(projectId: $projectId, pagination: $pagination) {
    pagination { cursor pageSize }
    results {
      __typename id name extensionType mimeType size lastModifiedOn
      ... on DesignItem { tipRootModel { id } }
    }
  }
}`

export const autodeskManufacturingDataModelListItemsTool: ToolConfig<
  MfgListItemsParams,
  MfgListItemsResponse
> = {
  id: 'autodesk_manufacturing_data_model_list_items',
  name: 'Autodesk Manufacturing Data Model List Items',
  description:
    "List the files (designs, drawings, other items) in a Fusion folder, or at a project's root, one page at a time.",
  version: '1.0.0',
  effect: 'read',
  oauth: AUTODESK_USER_OAUTH,

  params: {
    accessToken: AUTODESK_ACCESS_TOKEN_PARAM,
    region: MFG_REGION_PARAM,
    hubId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Hub ID; required with Folder ID',
    },
    folderId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: "Folder ID from List Folders; leave empty to list the project's root items",
    },
    projectId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Project ID; required when Folder ID is empty',
    },
    cursor: CURSOR_PARAM,
    limit: limitParam('Items per page'),
  },

  request: {
    url: MFG_DATA_MODEL_GRAPHQL_URL,
    method: 'POST',
    headers: mfgHeaders,
    body: (params) => {
      const pagination = paginationInput(params.cursor, pageLimit(params.limit, 'limit'))
      const folderId = optionalText(params.folderId)
      if (folderId) {
        const hubId = optionalText(params.hubId)
        if (!hubId) throw new Error('Hub ID is required to list the items in a folder')
        return { query: ITEMS_BY_FOLDER_QUERY, variables: { hubId, folderId, pagination } }
      }
      const projectId = optionalText(params.projectId)
      if (!projectId) throw new Error('Provide a Folder ID (with Hub ID) or a Project ID')
      return { query: ITEMS_BY_PROJECT_QUERY, variables: { projectId, pagination } }
    },
  },
  errorExtractor: ErrorExtractorId.AUTODESK_ERRORS,

  transformResponse: async (response) => {
    const { data } = await readMfgGraphQl(response)
    const { results, nextCursor, pageSize } = graphQlList(data.itemsByFolder ?? data.itemsByProject)
    return {
      success: true,
      output: {
        items: results.map((item) => ({
          type: str(item.__typename),
          id: str(item.id),
          name: str(item.name),
          extensionType: str(item.extensionType),
          mimeType: str(item.mimeType),
          size: str(item.size),
          lastModifiedOn: str(item.lastModifiedOn),
          tipRootModelId: str(obj(item, 'tipRootModel')?.id),
        })),
        nextCursor,
        pageSize,
      },
    }
  },

  outputs: {
    items: {
      type: 'array',
      description: 'Items in this page',
      items: {
        type: 'object',
        properties: {
          type: {
            type: 'string',
            description: 'Item kind: DesignItem, DrawingItem, ConfiguredDesignItem, or BasicItem',
            nullable: true,
          },
          id: { type: 'string', description: 'Item ID (urn:adsk.wipprod:dm.lineage:...)' },
          name: { type: 'string', description: 'Item name', nullable: true },
          extensionType: { type: 'string', description: 'Item extension type', nullable: true },
          mimeType: { type: 'string', description: 'MIME type', nullable: true },
          size: { type: 'string', description: 'Size in bytes', nullable: true },
          lastModifiedOn: { type: 'string', description: 'Last modified time', nullable: true },
          tipRootModelId: {
            type: 'string',
            description: 'Latest root model ID (designs only)',
            nullable: true,
          },
        },
      },
    },
    ...PAGINATION_OUTPUTS,
  },
}
