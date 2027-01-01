import type { BrevoCreatedResponse, BrevoCreateListParams } from '@/tools/brevo/types'
import {
  BREVO_AUTH_PARAMS,
  BREVO_OAUTH,
  brevoJsonHeaders,
  brevoUrl,
  createdId,
} from '@/tools/brevo/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import { parseIntegerParam } from '@/tools/shared/integer-param'
import type { ToolConfig } from '@/tools/types'

/** https://developers.brevo.com/reference/create-list */
export const brevoCreateListTool: ToolConfig<BrevoCreateListParams, BrevoCreatedResponse> = {
  id: 'brevo_create_list',
  name: 'Brevo Create List',
  description: 'Create an empty contact list in a folder.',
  version: '1.0.0',
  effect: 'write',
  oauth: BREVO_OAUTH,
  errorExtractor: ErrorExtractorId.STANDARD_MESSAGE,
  params: {
    ...BREVO_AUTH_PARAMS,
    name: { type: 'string', required: true, visibility: 'user-or-llm', description: 'List name' },
    folderId: {
      type: 'number',
      required: true,
      visibility: 'user-or-llm',
      description: 'ID of the folder to create the list in',
    },
  },
  request: {
    url: () => brevoUrl('/contacts/lists'),
    method: 'POST',
    headers: brevoJsonHeaders,
    body: (params) => ({
      name: params.name,
      folderId: parseIntegerParam(params.folderId, 'folderId', { min: 1 }),
    }),
  },
  transformResponse: async (response) => ({
    success: true,
    output: { id: await createdId(response) },
  }),
  outputs: {
    id: { type: 'number', description: 'ID of the new list', nullable: true },
  },
}
