import { toBooleanFromInput } from '@sim/utils/coerce'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { LookerFoldersResponse, LookerSearchFoldersParams } from '@/tools/looker/types'
import {
  LOOKER_FOLDER_PROPERTIES,
  lookerAuthParams,
  lookerOAuth,
  lookerPageParams,
  lookerPageQuery,
  lookerReadRequest,
  lookerText,
  lookerUrl,
  mapLookerFolder,
  readLookerRecords,
} from '@/tools/looker/utils'
import type { ToolConfig } from '@/tools/types'

/**
 * Searches folders; with no criteria it lists them a page at a time.
 *
 * @see https://docs.cloud.google.com/looker/docs/reference/looker-api/latest/methods/Folder/search_folders
 */
export const lookerSearchFoldersTool: ToolConfig<LookerSearchFoldersParams, LookerFoldersResponse> =
  {
    id: 'looker_search_folders',
    name: 'Looker Search Folders',
    description: 'Find or list folders by name, parent folder, or creator',
    version: '1.0.0',
    effect: 'read',
    errorExtractor: ErrorExtractorId.STANDARD_MESSAGE,
    oauth: lookerOAuth,
    params: {
      ...lookerAuthParams,
      name: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description: 'Match the folder name; use % as a wildcard',
      },
      parentId: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description: 'Only folders inside this folder',
      },
      creatorId: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description: 'Only folders created by this user',
      },
      folderId: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description: 'Match a folder ID',
      },
      isSharedRoot: {
        type: 'boolean',
        required: false,
        visibility: 'user-or-llm',
        description: 'true to match the root Shared folder',
      },
      isUsersRoot: {
        type: 'boolean',
        required: false,
        visibility: 'user-or-llm',
        description: 'true to match the root Users folder',
      },
      filterOr: {
        type: 'boolean',
        required: false,
        visibility: 'user-or-llm',
        description: 'Match any of the criteria instead of all of them',
      },
      ...lookerPageParams,
    },
    request: {
      ...lookerReadRequest,
      url: (params) =>
        lookerUrl(params.instanceUrl, '/folders/search', {
          name: lookerText(params.name),
          parent_id: lookerText(params.parentId),
          creator_id: lookerText(params.creatorId),
          id: lookerText(params.folderId),
          is_shared_root: toBooleanFromInput(params.isSharedRoot),
          is_users_root: toBooleanFromInput(params.isUsersRoot),
          filter_or: toBooleanFromInput(params.filterOr),
          ...lookerPageQuery(params),
        }),
    },
    transformResponse: async (response) => {
      const folders = (await readLookerRecords(response)).map(mapLookerFolder)
      return { success: true, output: { folders, count: folders.length } }
    },
    outputs: {
      folders: {
        type: 'array',
        description: 'Folders found',
        items: { type: 'object', properties: LOOKER_FOLDER_PROPERTIES },
      },
      count: { type: 'number', description: 'Number of folders on this page' },
    },
  }
