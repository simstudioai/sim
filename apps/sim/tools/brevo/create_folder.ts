import type { BrevoCreatedResponse, BrevoFolderNameParams } from '@/tools/brevo/types'
import {
  BREVO_AUTH_PARAMS,
  BREVO_OAUTH,
  brevoJsonHeaders,
  brevoUrl,
  createdId,
} from '@/tools/brevo/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig } from '@/tools/types'

/** https://developers.brevo.com/reference/create-folder */
export const brevoCreateFolderTool: ToolConfig<BrevoFolderNameParams, BrevoCreatedResponse> = {
  id: 'brevo_create_folder',
  name: 'Brevo Create Folder',
  description: 'Create a folder to group contact lists.',
  version: '1.0.0',
  effect: 'write',
  oauth: BREVO_OAUTH,
  errorExtractor: ErrorExtractorId.STANDARD_MESSAGE,
  params: {
    ...BREVO_AUTH_PARAMS,
    name: { type: 'string', required: true, visibility: 'user-or-llm', description: 'Folder name' },
  },
  request: {
    url: () => brevoUrl('/contacts/folders'),
    method: 'POST',
    headers: brevoJsonHeaders,
    body: (params) => ({ name: params.name }),
  },
  transformResponse: async (response) => ({
    success: true,
    output: { id: await createdId(response) },
  }),
  outputs: {
    id: { type: 'number', description: 'ID of the new folder', nullable: true },
  },
}
