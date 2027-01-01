import { toNumberOrNull } from '@sim/utils/coerce'
import { toArray, toRecord } from '@sim/utils/object'
import { BREVO_FOLDER_PROPERTIES, BREVO_PAGE_COUNT_OUTPUT } from '@/tools/brevo/outputs'
import type { BrevoFoldersPageResponse, BrevoPageParams } from '@/tools/brevo/types'
import {
  BREVO_AUTH_PARAMS,
  BREVO_OAUTH,
  BREVO_READ,
  brevoPageParams,
  brevoPageQuery,
  brevoUrl,
  pickBrevo,
} from '@/tools/brevo/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig } from '@/tools/types'

/** https://developers.brevo.com/reference/get-folders */
export const brevoListFoldersTool: ToolConfig<BrevoPageParams, BrevoFoldersPageResponse> = {
  id: 'brevo_list_folders',
  name: 'Brevo List Folders',
  description: 'List the folders that group contact lists, one page at a time.',
  version: '1.0.0',
  effect: 'read',
  oauth: BREVO_OAUTH,
  errorExtractor: ErrorExtractorId.STANDARD_MESSAGE,
  params: { ...BREVO_AUTH_PARAMS, ...brevoPageParams(10, 50) },
  request: {
    ...BREVO_READ,
    url: (params) => brevoUrl('/contacts/folders', brevoPageQuery(params, 50)),
  },
  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: {
        folders: toArray(data.folders).map((folder) => pickBrevo(folder, BREVO_FOLDER_PROPERTIES)),
        count: toNumberOrNull(data.count),
      },
    }
  },
  outputs: {
    folders: {
      type: 'array',
      description: 'Folders on this page',
      items: { type: 'object', properties: BREVO_FOLDER_PROPERTIES },
    },
    count: BREVO_PAGE_COUNT_OUTPUT,
  },
}
