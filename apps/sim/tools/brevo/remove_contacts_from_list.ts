import { toBooleanFromInput } from '@sim/utils/coerce'
import {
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
        'Remove every contact from the list instead of the ones given; runs as a background process',
    },
  },
  request: {
    url: (params) =>
      brevoUrl(`/contacts/lists/${brevoId(params.listId, 'listId')}/contacts/remove`),
    method: 'POST',
    headers: brevoJsonHeaders,
    body: (params) => (toBooleanFromInput(params.all) ? { all: true } : membershipBody(params)),
  },
  transformResponse: async (response) => ({
    success: true,
    output: await membershipResult(response),
  }),
  outputs: LIST_MEMBERSHIP_OUTPUTS,
}
