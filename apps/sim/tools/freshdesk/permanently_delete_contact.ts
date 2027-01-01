import { FRESHDESK_CONTACT_ID_PARAM } from '@/tools/freshdesk/params'
import type {
  FreshdeskContactIdResponse,
  FreshdeskPermanentlyDeleteContactParams,
} from '@/tools/freshdesk/types'
import {
  FRESHDESK_AUTH_PARAMS,
  FRESHDESK_OAUTH,
  FRESHDESK_WRITE,
  freshdeskBoolean,
  freshdeskId,
  freshdeskUrl,
  parseFreshdeskId,
} from '@/tools/freshdesk/utils'
import { FRESHWORKS_ERROR_EXTRACTOR } from '@/tools/shared/freshworks'
import type { ToolConfig } from '@/tools/types'

export const freshdeskPermanentlyDeleteContactTool: ToolConfig<
  FreshdeskPermanentlyDeleteContactParams,
  FreshdeskContactIdResponse
> = {
  id: 'freshdesk_permanently_delete_contact',
  name: 'Freshdesk Permanently Delete Contact',
  description:
    'Erase a contact and all of their tickets for good, such as for a GDPR request. The contact must be soft-deleted first unless force is set. This cannot be undone.',
  version: '1.0.0',
  effect: 'write',
  oauth: FRESHDESK_OAUTH,
  errorExtractor: FRESHWORKS_ERROR_EXTRACTOR,
  params: {
    ...FRESHDESK_AUTH_PARAMS,
    ...FRESHDESK_CONTACT_ID_PARAM,
    force: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Whether to erase a contact that was not soft-deleted first',
    },
  },
  request: {
    ...FRESHDESK_WRITE,
    url: (params) =>
      freshdeskUrl(
        params.domain,
        `/contacts/${freshdeskId(params.contactId, 'contactId')}/hard_delete`,
        { force: freshdeskBoolean(params.force, 'force') || undefined }
      ),
    method: 'DELETE',
  },
  transformResponse: async (_response, params) => ({
    success: true,
    output: { contactId: parseFreshdeskId(params?.contactId) ?? '' },
  }),
  outputs: {
    contactId: { type: 'string', description: 'ID of the erased contact' },
  },
}
