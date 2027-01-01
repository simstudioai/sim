import { toNumberOrNull } from '@sim/utils/coerce'
import { toArray, toRecord } from '@sim/utils/object'
import { BREVO_CONTACT_PROPERTIES, BREVO_PAGE_COUNT_OUTPUT } from '@/tools/brevo/outputs'
import type { BrevoContactsPageResponse, BrevoListListContactsParams } from '@/tools/brevo/types'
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

/** https://developers.brevo.com/reference/get-contacts-from-list */
export const brevoListListContactsTool: ToolConfig<
  BrevoListListContactsParams,
  BrevoContactsPageResponse
> = {
  id: 'brevo_list_list_contacts',
  name: 'Brevo List Contacts in List',
  description: 'List the contacts in a list, newest first, one page at a time.',
  version: '1.0.0',
  effect: 'read',
  oauth: BREVO_OAUTH,
  errorExtractor: ErrorExtractorId.STANDARD_MESSAGE,
  params: {
    ...BREVO_AUTH_PARAMS,
    listId: { type: 'string', required: true, visibility: 'user-or-llm', description: 'List ID' },
    modifiedSince: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Only contacts changed after this date-time, such as 2026-01-31T09:00:00.000+01:00',
    },
    ...brevoPageParams(50, 500),
  },
  request: {
    ...BREVO_READ,
    url: (params) =>
      brevoUrl(`/contacts/lists/${brevoId(params.listId, 'listId')}/contacts`, {
        modifiedSince: params.modifiedSince?.trim(),
        ...brevoPageQuery(params, 500),
      }),
  },
  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: {
        contacts: toArray(data.contacts).map((contact) =>
          pickBrevo(contact, BREVO_CONTACT_PROPERTIES)
        ),
        count: toNumberOrNull(data.count),
      },
    }
  },
  outputs: {
    contacts: {
      type: 'array',
      description: 'Contacts on this page',
      items: { type: 'object', properties: BREVO_CONTACT_PROPERTIES },
    },
    count: BREVO_PAGE_COUNT_OUTPUT,
  },
}
