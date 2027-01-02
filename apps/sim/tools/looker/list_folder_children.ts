import { ErrorExtractorId } from '@/tools/error-extractors'
import type { LookerFoldersResponse, LookerListFolderChildrenParams } from '@/tools/looker/types'
import {
  LOOKER_FOLDER_PROPERTIES,
  lookerAuthParams,
  lookerOAuth,
  lookerPageParams,
  lookerPageQuery,
  lookerReadRequest,
  lookerSegment,
  lookerUrl,
  mapLookerFolder,
  readLookerRecords,
} from '@/tools/looker/utils'
import type { ToolConfig } from '@/tools/types'

/** @see https://docs.cloud.google.com/looker/docs/reference/looker-api/latest/methods/Folder/folder_children */
export const lookerListFolderChildrenTool: ToolConfig<
  LookerListFolderChildrenParams,
  LookerFoldersResponse
> = {
  id: 'looker_list_folder_children',
  name: 'Looker List Folder Children',
  description: 'List the folders directly inside a folder',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: ErrorExtractorId.STANDARD_MESSAGE,
  oauth: lookerOAuth,
  params: {
    ...lookerAuthParams,
    folderId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'ID of the parent folder',
    },
    ...lookerPageParams,
  },
  request: {
    ...lookerReadRequest,
    url: (params) =>
      lookerUrl(
        params.instanceUrl,
        `/folders/${lookerSegment(params.folderId, 'Folder ID')}/children`,
        lookerPageQuery(params)
      ),
  },
  transformResponse: async (response) => {
    const folders = (await readLookerRecords(response)).map(mapLookerFolder)
    return { success: true, output: { folders, count: folders.length } }
  },
  outputs: {
    folders: {
      type: 'array',
      description: 'Child folders',
      items: { type: 'object', properties: LOOKER_FOLDER_PROPERTIES },
    },
    count: { type: 'number', description: 'Number of folders on this page' },
  },
}
