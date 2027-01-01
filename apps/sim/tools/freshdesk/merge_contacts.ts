import type {
  FreshdeskMergeContactsParams,
  FreshdeskMergeContactsResponse,
} from '@/tools/freshdesk/types'
import {
  FRESHDESK_AUTH_PARAMS,
  FRESHDESK_OAUTH,
  FRESHDESK_WRITE,
  freshdeskId,
  freshdeskIds,
  freshdeskUrl,
  parseFreshdeskId,
} from '@/tools/freshdesk/utils'
import {
  FRESHWORKS_ERROR_EXTRACTOR,
  freshworksBody,
  freshworksList,
  freshworksNumericId,
} from '@/tools/shared/freshworks'
import type { ToolConfig } from '@/tools/types'

function primaryId(params: FreshdeskMergeContactsParams): number {
  return freshworksNumericId(
    freshdeskId(params.primaryContactId, 'primaryContactId'),
    'primaryContactId'
  )
}

function secondaryIds(params: FreshdeskMergeContactsParams): number[] {
  const ids = freshdeskIds(params.secondaryContactIds, 'secondaryContactIds') ?? []
  if (ids.length === 0) throw new Error('secondaryContactIds is required')
  if (ids.includes(primaryId(params))) {
    throw new Error('secondaryContactIds must not include primaryContactId')
  }
  return ids
}

export const freshdeskMergeContactsTool: ToolConfig<
  FreshdeskMergeContactsParams,
  FreshdeskMergeContactsResponse
> = {
  id: 'freshdesk_merge_contacts',
  name: 'Freshdesk Merge Contacts',
  description:
    'Merge duplicate contacts into a primary contact. When both have a phone, mobile, Twitter handle or external ID, say which one to keep.',
  version: '1.0.0',
  effect: 'write',
  oauth: FRESHDESK_OAUTH,
  errorExtractor: FRESHWORKS_ERROR_EXTRACTOR,
  params: {
    ...FRESHDESK_AUTH_PARAMS,
    primaryContactId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'ID of the contact to keep',
    },
    secondaryContactIds: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Comma-separated IDs of the contacts to merge into it',
    },
    email: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Primary email address the merged contact keeps',
    },
    phone: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Phone number the merged contact keeps',
    },
    mobile: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Mobile number the merged contact keeps',
    },
    twitterId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Twitter handle the merged contact keeps',
    },
    uniqueExternalId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'External ID the merged contact keeps',
    },
    otherEmails: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Comma-separated additional email addresses the merged contact keeps',
    },
    companyIds: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Comma-separated IDs of the companies the merged contact belongs to',
    },
  },
  request: {
    ...FRESHDESK_WRITE,
    url: (params) => freshdeskUrl(params.domain, '/contacts/merge'),
    method: 'POST',
    body: (params) => {
      const contact = freshworksBody({
        email: params.email?.trim(),
        phone: params.phone?.trim(),
        mobile: params.mobile?.trim(),
        twitter_id: params.twitterId?.trim(),
        unique_external_id: params.uniqueExternalId?.trim(),
        other_emails: freshworksList(params.otherEmails, 'otherEmails'),
        company_ids: freshdeskIds(params.companyIds, 'companyIds'),
      })
      return freshworksBody({
        primary_contact_id: primaryId(params),
        secondary_contact_ids: secondaryIds(params),
        contact: Object.keys(contact).length > 0 ? contact : undefined,
      })
    },
  },
  transformResponse: async (_response, params) => ({
    success: true,
    output: {
      primaryContactId: parseFreshdeskId(params?.primaryContactId) ?? '',
      secondaryContactIds: params ? secondaryIds(params) : [],
    },
  }),
  outputs: {
    primaryContactId: { type: 'string', description: 'ID of the contact kept' },
    secondaryContactIds: {
      type: 'array',
      description: 'IDs of the contacts merged into it',
      items: { type: 'number' },
    },
  },
}
