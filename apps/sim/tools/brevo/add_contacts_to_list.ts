import {
  LIST_MEMBERSHIP_OUTPUTS,
  LIST_MEMBERSHIP_PARAMS,
  membershipBody,
  membershipResult,
} from '@/tools/brevo/list_membership'
import type { BrevoListMembershipParams, BrevoListMembershipResponse } from '@/tools/brevo/types'
import {
  BREVO_AUTH_PARAMS,
  BREVO_OAUTH,
  brevoId,
  brevoJsonHeaders,
  brevoUrl,
} from '@/tools/brevo/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig } from '@/tools/types'

/** https://developers.brevo.com/reference/add-contact-to-list */
export const brevoAddContactsToListTool: ToolConfig<
  BrevoListMembershipParams,
  BrevoListMembershipResponse
> = {
  id: 'brevo_add_contacts_to_list',
  name: 'Brevo Add Contacts to List',
  description:
    'Add up to 150 existing contacts to a list by email, contact ID or ext_id (one kind per call).',
  version: '1.0.0',
  effect: 'write',
  oauth: BREVO_OAUTH,
  errorExtractor: ErrorExtractorId.STANDARD_MESSAGE,
  params: { ...BREVO_AUTH_PARAMS, ...LIST_MEMBERSHIP_PARAMS },
  request: {
    url: (params) => brevoUrl(`/contacts/lists/${brevoId(params.listId, 'listId')}/contacts/add`),
    method: 'POST',
    headers: brevoJsonHeaders,
    body: membershipBody,
  },
  transformResponse: async (response) => ({
    success: true,
    output: await membershipResult(response),
  }),
  outputs: LIST_MEMBERSHIP_OUTPUTS,
}
