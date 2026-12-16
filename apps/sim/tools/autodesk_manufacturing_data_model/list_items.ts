import { toStringOrNull } from '@sim/utils/coerce'
import {
  CURSOR_PARAM,
  graphQlList,
  limitParam,
  obj,
  optionalText,
  PAGINATION_OUTPUTS,
  pageLimit,
  paginationInput,
  requireGraphQlObject,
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

/** `ItemTypeEnum`, the item kinds `ItemFilterInput.itemType` matches. */
const ITEM_TYPES = ['MFG_DESIGN_ITEM', 'MFG_DRAWING_ITEM'] as const

const ITEMS_BY_FOLDER_QUERY = `query GetItemsByFolder($hubId: ID!, $folderId: ID!, $filter: ItemFilterInput, $pagination: PaginationInput) {
  itemsByFolder(hubId: $hubId, folderId: $folderId, filter: $filter, pagination: $pagination) {
    pagination { cursor pageSize }
    results {
      __typename id name extensionType mimeType size lastModifiedOn
      ... on DesignItem { tipRootModel { id } }
    }
  }
}`

const ITEMS_BY_PROJECT_QUERY = `query GetItemsByProject($projectId: ID!, $filter: ItemFilterInput, $pagination: PaginationInput) {
  itemsByProject(projectId: $projectId, filter: $filter, pagination: $pagination) {
    pagination { cursor pageSize }
    results {
      __typename id name extensionType mimeType size lastModifiedOn
      ... on DesignItem { tipRootModel { id } }
    }
  }
}`

/** An `ItemFilterInput` from an exact name and an item type, or `undefined` when neither is set. */
function itemFilterInput(
  name: unknown,
  itemType: unknown
): { name?: string; itemType?: string } | undefined {
  const exactName = optionalText(name)
  const type = optionalText(itemType)?.toUpperCase()
  if (type && !(ITEM_TYPES as readonly string[]).includes(type)) {
    throw new Error(`itemType must be one of ${ITEM_TYPES.join(', ')}`)
  }
  if (!exactName && !type) return undefined
  return { ...(exactName ? { name: exactName } : {}), ...(type ? { itemType: type } : {}) }
}

export const autodeskManufacturingDataModelListItemsTool: ToolConfig<
  MfgListItemsParams,
  MfgListItemsResponse
> = {
  id: 'autodesk_manufacturing_data_model_list_items',
  name: 'Autodesk Manufacturing Data Model List Items',
  description:
    "List the files (designs, drawings, other items) in a Fusion folder, or at a project's root, one page at a time, optionally only those with an exact name or of one type.",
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
    itemName: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Return only items with exactly this name (exact match only)',
    },
    itemType: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Return only items of this type: MFG_DESIGN_ITEM (designs) or MFG_DRAWING_ITEM (drawings)',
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
      const filter = itemFilterInput(params.itemName, params.itemType)
      const folderId = optionalText(params.folderId)
      if (folderId) {
        const hubId = optionalText(params.hubId)
        if (!hubId) throw new Error('Hub ID is required to list the items in a folder')
        return {
          query: ITEMS_BY_FOLDER_QUERY,
          variables: { hubId, folderId, filter, pagination },
        }
      }
      const projectId = optionalText(params.projectId)
      if (!projectId) throw new Error('Provide a Folder ID (with Hub ID) or a Project ID')
      return { query: ITEMS_BY_PROJECT_QUERY, variables: { projectId, filter, pagination } }
    },
  },
  errorExtractor: ErrorExtractorId.AUTODESK_ERRORS,

  transformResponse: async (response, params) => {
    const { data } = await readMfgGraphQl(response)
    const byFolder = Boolean(optionalText(params?.folderId))
    const { results, nextCursor, pageSize } = graphQlList(
      requireGraphQlObject(
        data,
        byFolder ? 'itemsByFolder' : 'itemsByProject',
        byFolder ? 'Folder not found' : 'Project not found'
      )
    )
    return {
      success: true,
      output: {
        items: results.map((item) => ({
          type: toStringOrNull(item.__typename),
          id: toStringOrNull(item.id),
          name: toStringOrNull(item.name),
          extensionType: toStringOrNull(item.extensionType),
          mimeType: toStringOrNull(item.mimeType),
          size: toStringOrNull(item.size),
          lastModifiedOn: toStringOrNull(item.lastModifiedOn),
          tipRootModelId: toStringOrNull(obj(item, 'tipRootModel')?.id),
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
