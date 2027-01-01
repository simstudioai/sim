import { BREVO_LIST_PROPERTIES } from '@/tools/brevo/outputs'
import type { BrevoGetListParams, BrevoListResponse } from '@/tools/brevo/types'
import {
  BREVO_AUTH_PARAMS,
  BREVO_OAUTH,
  BREVO_READ,
  brevoId,
  brevoUrl,
  pickBrevo,
} from '@/tools/brevo/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig } from '@/tools/types'

/** https://developers.brevo.com/reference/get-list */
export const brevoGetListTool: ToolConfig<BrevoGetListParams, BrevoListResponse> = {
  id: 'brevo_get_list',
  name: 'Brevo Get List',
  description:
    'Get a contact list with its folder, number of contacts, and statistics of the campaigns sent to it.',
  version: '1.0.0',
  effect: 'read',
  oauth: BREVO_OAUTH,
  errorExtractor: ErrorExtractorId.STANDARD_MESSAGE,
  params: {
    ...BREVO_AUTH_PARAMS,
    listId: { type: 'string', required: true, visibility: 'user-or-llm', description: 'List ID' },
    startDate: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Only count campaigns sent from this date-time, such as 2026-01-01T00:00:00.000Z; requires endDate',
    },
    endDate: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Only count campaigns sent up to this date-time, such as 2026-01-31T23:59:59.000Z; requires startDate',
    },
  },
  request: {
    ...BREVO_READ,
    url: (params) =>
      brevoUrl(`/contacts/lists/${brevoId(params.listId, 'listId')}`, {
        startDate: params.startDate?.trim(),
        endDate: params.endDate?.trim(),
      }),
  },
  transformResponse: async (response) => ({
    success: true,
    output: { list: pickBrevo(await response.json(), BREVO_LIST_PROPERTIES) },
  }),
  outputs: {
    list: { type: 'json', description: 'The list', properties: BREVO_LIST_PROPERTIES },
  },
}
