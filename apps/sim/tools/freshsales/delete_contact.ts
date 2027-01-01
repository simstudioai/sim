import { recordIdParam } from '@/tools/freshsales/params'
import type { FreshsalesContactIdParams, FreshsalesDeletedResponse } from '@/tools/freshsales/types'
import {
  FRESHSALES_AUTH_PARAMS,
  FRESHSALES_ERROR_EXTRACTOR,
  FRESHSALES_OAUTH,
  FRESHSALES_WRITE,
  freshsalesId,
  freshsalesUrl,
} from '@/tools/freshsales/utils'
import type { ToolConfig } from '@/tools/types'

export const freshsalesDeleteContactTool: ToolConfig<
  FreshsalesContactIdParams,
  FreshsalesDeletedResponse
> = {
  id: 'freshsales_delete_contact',
  name: 'Freshsales Delete Contact',
  description: 'Delete a contact.',
  version: '1.0.0',
  effect: 'write',
  oauth: FRESHSALES_OAUTH,
  errorExtractor: FRESHSALES_ERROR_EXTRACTOR,
  params: {
    ...FRESHSALES_AUTH_PARAMS,
    contactId: recordIdParam('ID of the contact to delete'),
  },
  request: {
    ...FRESHSALES_WRITE,
    url: (params) =>
      freshsalesUrl(params.domain, `/contacts/${freshsalesId(params.contactId, 'contactId')}`),
    method: 'DELETE',
  },
  transformResponse: async (_response, params) => ({
    success: true,
    output: { deleted: true, id: freshsalesId(params?.contactId, 'contactId') },
  }),
  outputs: {
    deleted: { type: 'boolean', description: 'True once Freshsales deleted the contact' },
    id: { type: 'string', description: 'ID of the deleted contact' },
  },
}
