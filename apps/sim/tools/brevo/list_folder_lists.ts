import { toNumberOrNull } from '@sim/utils/coerce'
import { toArray, toRecord } from '@sim/utils/object'
import { BREVO_LIST_SUMMARY_PROPERTIES, BREVO_PAGE_COUNT_OUTPUT } from '@/tools/brevo/outputs'
import type { BrevoListFolderListsParams, BrevoListsPageResponse } from '@/tools/brevo/types'
import {
  BREVO_AUTH_PARAMS,
  BREVO_OAUTH,
  BREVO_READ,
  brevoId,
  brevoPageParams,
  brevoPageQuery,
  brevoUrl,
  pickBrevo,
} from '@/tools/brevo/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig } from '@/tools/types'

/** https://developers.brevo.com/reference/get-folder-lists */
export const brevoListFolderListsTool: ToolConfig<
  BrevoListFolderListsParams,
  BrevoListsPageResponse
> = {
  id: 'brevo_list_folder_lists',
  name: 'Brevo List Lists in Folder',
  description: 'List the contact lists in a folder, one page at a time.',
  version: '1.0.0',
  effect: 'read',
  oauth: BREVO_OAUTH,
  errorExtractor: ErrorExtractorId.STANDARD_MESSAGE,
  params: {
    ...BREVO_AUTH_PARAMS,
    folderId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Folder ID',
    },
    ...brevoPageParams(10, 50),
  },
  request: {
    ...BREVO_READ,
    url: (params) =>
      brevoUrl(
        `/contacts/folders/${brevoId(params.folderId, 'folderId')}/lists`,
        brevoPageQuery(params, 50)
      ),
  },
  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: {
        lists: toArray(data.lists).map((list) => pickBrevo(list, BREVO_LIST_SUMMARY_PROPERTIES)),
        count: toNumberOrNull(data.count),
      },
    }
  },
  outputs: {
    lists: {
      type: 'array',
      description: 'Lists on this page',
      items: { type: 'object', properties: BREVO_LIST_SUMMARY_PROPERTIES },
    },
    count: BREVO_PAGE_COUNT_OUTPUT,
  },
}
