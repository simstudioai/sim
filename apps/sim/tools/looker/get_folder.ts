import { ErrorExtractorId } from '@/tools/error-extractors'
import type { LookerGetFolderParams, LookerGetFolderResponse } from '@/tools/looker/types'
import {
  LOOKER_FOLDER_PROPERTIES,
  lookerAuthParams,
  lookerOAuth,
  lookerReadRequest,
  lookerSegment,
  lookerUrl,
  mapLookerFolder,
  readLookerRecord,
} from '@/tools/looker/utils'
import type { ToolConfig } from '@/tools/types'

/** @see https://docs.cloud.google.com/looker/docs/reference/looker-api/latest/methods/Folder/folder */
export const lookerGetFolderTool: ToolConfig<LookerGetFolderParams, LookerGetFolderResponse> = {
  id: 'looker_get_folder',
  name: 'Looker Get Folder',
  description: 'Read a folder: its name, parent, creator, and number of child folders',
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
      description: 'Folder ID',
    },
  },
  request: {
    ...lookerReadRequest,
    url: (params) =>
      lookerUrl(params.instanceUrl, `/folders/${lookerSegment(params.folderId, 'Folder ID')}`),
  },
  transformResponse: async (response) => ({
    success: true,
    output: { folder: mapLookerFolder(await readLookerRecord(response)) },
  }),
  outputs: {
    folder: { type: 'object', description: 'The folder', properties: LOOKER_FOLDER_PROPERTIES },
  },
}
