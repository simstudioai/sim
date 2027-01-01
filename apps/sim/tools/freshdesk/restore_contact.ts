import { FRESHDESK_CONTACT_ID_PARAM } from '@/tools/freshdesk/params'
import type { FreshdeskContactIdParams, FreshdeskContactIdResponse } from '@/tools/freshdesk/types'
import {
  FRESHDESK_AUTH_PARAMS,
  FRESHDESK_OAUTH,
  FRESHDESK_WRITE,
  freshdeskId,
  freshdeskUrl,
  parseFreshdeskId,
} from '@/tools/freshdesk/utils'
import { FRESHWORKS_ERROR_EXTRACTOR } from '@/tools/shared/freshworks'
import type { ToolConfig } from '@/tools/types'

export const freshdeskRestoreContactTool: ToolConfig<
  FreshdeskContactIdParams,
  FreshdeskContactIdResponse
> = {
  id: 'freshdesk_restore_contact',
  name: 'Freshdesk Restore Contact',
  description: 'Bring back a soft-deleted contact.',
  version: '1.0.0',
  effect: 'write',
  oauth: FRESHDESK_OAUTH,
  errorExtractor: FRESHWORKS_ERROR_EXTRACTOR,
  params: {
    ...FRESHDESK_AUTH_PARAMS,
    ...FRESHDESK_CONTACT_ID_PARAM,
  },
  request: {
    ...FRESHDESK_WRITE,
    url: (params) =>
      freshdeskUrl(
        params.domain,
        `/contacts/${freshdeskId(params.contactId, 'contactId')}/restore`
      ),
    method: 'PUT',
  },
  transformResponse: async (_response, params) => ({
    success: true,
    output: { contactId: parseFreshdeskId(params?.contactId) ?? '' },
  }),
  outputs: {
    contactId: { type: 'string', description: 'ID of the contact' },
  },
}
