import type { BrevoFolderIdParams, BrevoFolderIdResponse } from '@/tools/brevo/types'
import {
  BREVO_AUTH_PARAMS,
  BREVO_OAUTH,
  brevoHeaders,
  brevoId,
  brevoUrl,
} from '@/tools/brevo/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig } from '@/tools/types'

/** https://developers.brevo.com/reference/delete-folder */
export const brevoDeleteFolderTool: ToolConfig<BrevoFolderIdParams, BrevoFolderIdResponse> = {
  id: 'brevo_delete_folder',
  name: 'Brevo Delete Folder',
  description: 'Permanently delete a folder and every contact list in it. This cannot be undone.',
  version: '1.0.0',
  effect: 'write',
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
  },
  request: {
    url: (params) => brevoUrl(`/contacts/folders/${brevoId(params.folderId, 'folderId')}`),
    method: 'DELETE',
    headers: brevoHeaders,
  },
  transformResponse: async (_response, params) => ({
    success: true,
    output: { folderId: String(params?.folderId ?? '').trim() },
  }),
  outputs: {
    folderId: { type: 'string', description: 'ID of the deleted folder' },
  },
}
