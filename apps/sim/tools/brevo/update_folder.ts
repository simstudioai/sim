import type { BrevoFolderIdResponse, BrevoUpdateFolderParams } from '@/tools/brevo/types'
import {
  BREVO_AUTH_PARAMS,
  BREVO_OAUTH,
  brevoId,
  brevoJsonHeaders,
  brevoUrl,
} from '@/tools/brevo/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig } from '@/tools/types'

/** https://developers.brevo.com/reference/update-folder */
export const brevoUpdateFolderTool: ToolConfig<BrevoUpdateFolderParams, BrevoFolderIdResponse> = {
  id: 'brevo_update_folder',
  name: 'Brevo Update Folder',
  description: 'Rename a folder.',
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
    name: { type: 'string', required: true, visibility: 'user-or-llm', description: 'New name' },
  },
  request: {
    url: (params) => brevoUrl(`/contacts/folders/${brevoId(params.folderId, 'folderId')}`),
    method: 'PUT',
    headers: brevoJsonHeaders,
    body: (params) => ({ name: params.name }),
  },
  transformResponse: async (_response, params) => ({
    success: true,
    output: { folderId: String(params?.folderId ?? '').trim() },
  }),
  outputs: {
    folderId: { type: 'string', description: 'ID of the renamed folder' },
  },
}
