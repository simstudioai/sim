import { toBooleanFromInput } from '@sim/utils/coerce'
import {
  givenContacts,
  LIST_MEMBERSHIP_OUTPUTS,
  LIST_MEMBERSHIP_PARAMS,
  membershipBody,
  membershipResult,
} from '@/tools/brevo/list_membership'
import type { BrevoListMembershipResponse, BrevoRemoveFromListParams } from '@/tools/brevo/types'
import {
  BREVO_AUTH_PARAMS,
  BREVO_OAUTH,
  brevoId,
  brevoJsonHeaders,
  brevoUrl,
} from '@/tools/brevo/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig } from '@/tools/types'

/** https://developers.brevo.com/reference/remove-contact-from-list */
export const brevoRemoveContactsFromListTool: ToolConfig<
  BrevoRemoveFromListParams,
  BrevoListMembershipResponse
> = {
  id: 'brevo_remove_contacts_from_list',
  name: 'Brevo Remove Contacts from List',
  description:
    'Remove up to 150 contacts from a list by email, contact ID or ext_id (one kind per call), or remove every contact. The contacts themselves are kept.',
  version: '1.0.0',
  effect: 'write',
  oauth: BREVO_OAUTH,
  errorExtractor: ErrorExtractorId.STANDARD_MESSAGE,
  params: {
    ...BREVO_AUTH_PARAMS,
    ...LIST_MEMBERSHIP_PARAMS,
    all: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Remove every contact from the list; runs as a background process. Not with emails, ids or extIds',
    },
  },
  request: {
    url: (params) =>
      brevoUrl(`/contacts/lists/${brevoId(params.listId, 'listId')}/contacts/remove`),
    method: 'POST',
    headers: brevoJsonHeaders,
    body: (params) => {
      if (!toBooleanFromInput(params.all)) return membershipBody(params)
      if (givenContacts(params).length > 0) {
        throw new Error('Give all or the contacts to remove (emails, ids or extIds), not both')
      }
      return { all: true }
    },
  },
  transformResponse: async (response) => ({
    success: true,
    output: await membershipResult(response),
  }),
  outputs: LIST_MEMBERSHIP_OUTPUTS,
}
