import type { BrevoListIdResponse, BrevoUpdateListParams } from '@/tools/brevo/types'
import {
  BREVO_AUTH_PARAMS,
  BREVO_OAUTH,
  brevoBody,
  brevoId,
  brevoJsonHeaders,
  brevoUrl,
} from '@/tools/brevo/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import { parseIntegerParam } from '@/tools/shared/integer-param'
import type { ToolConfig } from '@/tools/types'

/** https://developers.brevo.com/reference/update-list */
export const brevoUpdateListTool: ToolConfig<BrevoUpdateListParams, BrevoListIdResponse> = {
  id: 'brevo_update_list',
  name: 'Brevo Update List',
  description: 'Rename a contact list or move it to another folder.',
  version: '1.0.0',
  effect: 'write',
  oauth: BREVO_OAUTH,
  errorExtractor: ErrorExtractorId.STANDARD_MESSAGE,
  params: {
    ...BREVO_AUTH_PARAMS,
    listId: { type: 'string', required: true, visibility: 'user-or-llm', description: 'List ID' },
    name: { type: 'string', required: false, visibility: 'user-or-llm', description: 'New name' },
    folderId: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'ID of the folder to move the list to',
    },
  },
  request: {
    url: (params) => brevoUrl(`/contacts/lists/${brevoId(params.listId, 'listId')}`),
    method: 'PUT',
    headers: brevoJsonHeaders,
    body: (params) => {
      const body = brevoBody({
        name: params.name?.trim(),
        folderId: parseIntegerParam(params.folderId, 'folderId', { min: 1 }),
      })
      if (Object.keys(body).length === 0) throw new Error('Give a new name or folderId')
      return body
    },
  },
  transformResponse: async (_response, params) => ({
    success: true,
    output: { listId: String(params?.listId ?? '').trim() },
  }),
  outputs: {
    listId: { type: 'string', description: 'ID of the updated list' },
  },
}
