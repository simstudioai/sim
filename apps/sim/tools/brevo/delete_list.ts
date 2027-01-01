import type { BrevoListIdParams, BrevoListIdResponse } from '@/tools/brevo/types'
import {
  BREVO_AUTH_PARAMS,
  BREVO_OAUTH,
  brevoHeaders,
  brevoId,
  brevoUrl,
} from '@/tools/brevo/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig } from '@/tools/types'

/** https://developers.brevo.com/reference/delete-list */
export const brevoDeleteListTool: ToolConfig<BrevoListIdParams, BrevoListIdResponse> = {
  id: 'brevo_delete_list',
  name: 'Brevo Delete List',
  description:
    'Permanently delete a contact list. Its contacts are kept, only removed from the list.',
  version: '1.0.0',
  effect: 'write',
  oauth: BREVO_OAUTH,
  errorExtractor: ErrorExtractorId.STANDARD_MESSAGE,
  params: {
    ...BREVO_AUTH_PARAMS,
    listId: { type: 'string', required: true, visibility: 'user-or-llm', description: 'List ID' },
  },
  request: {
    url: (params) => brevoUrl(`/contacts/lists/${brevoId(params.listId, 'listId')}`),
    method: 'DELETE',
    headers: brevoHeaders,
  },
  transformResponse: async (_response, params) => ({
    success: true,
    output: { listId: String(params?.listId ?? '').trim() },
  }),
  outputs: {
    listId: { type: 'string', description: 'ID of the deleted list' },
  },
}
