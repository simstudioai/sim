import { FRESHDESK_CONTACT_PROPERTIES } from '@/tools/freshdesk/outputs'
import type {
  FreshdeskContactsResponse,
  FreshdeskListContactsParams,
} from '@/tools/freshdesk/types'
import {
  FRESHDESK_AUTH_PARAMS,
  FRESHDESK_OAUTH,
  FRESHDESK_PAGE_PARAMS,
  FRESHDESK_READ,
  freshdeskNextPage,
  freshdeskPage,
  freshdeskUrl,
  mapFreshdeskList,
} from '@/tools/freshdesk/utils'
import {
  FRESHWORKS_ERROR_EXTRACTOR,
  freshworksWholeNumber,
  NEXT_PAGE_OUTPUT,
} from '@/tools/shared/freshworks'
import type { ToolConfig } from '@/tools/types'

export const freshdeskListContactsTool: ToolConfig<
  FreshdeskListContactsParams,
  FreshdeskContactsResponse
> = {
  id: 'freshdesk_list_contacts',
  name: 'Freshdesk List Contacts',
  description:
    'List contacts in alphabetical order, optionally by email, phone, company, state or type. Blocked and deleted contacts only show with that state.',
  version: '1.0.0',
  effect: 'read',
  oauth: FRESHDESK_OAUTH,
  errorExtractor: FRESHWORKS_ERROR_EXTRACTOR,
  params: {
    ...FRESHDESK_AUTH_PARAMS,
    email: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only the contact with this email address',
    },
    mobile: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only contacts with this mobile number',
    },
    phone: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only contacts with this phone number',
    },
    companyId: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only contacts of this company',
    },
    state: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only contacts that are blocked, deleted, unverified or verified',
    },
    contactType: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only contacts of this type: contact or visitor',
    },
    updatedSince: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only contacts updated since this time (ISO 8601)',
    },
    ...FRESHDESK_PAGE_PARAMS,
  },
  request: {
    ...FRESHDESK_READ,
    url: (params) =>
      freshdeskUrl(params.domain, '/contacts', {
        email: params.email?.trim(),
        mobile: params.mobile?.trim(),
        phone: params.phone?.trim(),
        company_id: freshworksWholeNumber(params.companyId, 'companyId'),
        state: params.state?.trim(),
        contact_type: params.contactType?.trim(),
        updated_since: params.updatedSince?.trim(),
        ...freshdeskPage(params),
      }),
  },
  transformResponse: async (response) => ({
    success: true,
    output: {
      contacts: mapFreshdeskList(await response.json(), FRESHDESK_CONTACT_PROPERTIES),
      nextPage: freshdeskNextPage(response),
    },
  }),
  outputs: {
    contacts: {
      type: 'array',
      description: 'Contacts on this page',
      items: { type: 'object', properties: FRESHDESK_CONTACT_PROPERTIES },
    },
    nextPage: NEXT_PAGE_OUTPUT,
  },
}
