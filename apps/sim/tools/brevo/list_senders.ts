import { toArray, toRecord } from '@sim/utils/object'
import { BREVO_SENDER_PROPERTIES } from '@/tools/brevo/outputs'
import type { BrevoListSendersParams, BrevoSendersResponse } from '@/tools/brevo/types'
import {
  BREVO_AUTH_PARAMS,
  BREVO_OAUTH,
  BREVO_READ,
  brevoUrl,
  pickBrevo,
} from '@/tools/brevo/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig } from '@/tools/types'

/** https://developers.brevo.com/reference/get-senders */
export const brevoListSendersTool: ToolConfig<BrevoListSendersParams, BrevoSendersResponse> = {
  id: 'brevo_list_senders',
  name: 'Brevo List Senders',
  description:
    'List the email senders (from name and address) set up in the account, for use in campaigns and templates.',
  version: '1.0.0',
  effect: 'read',
  oauth: BREVO_OAUTH,
  errorExtractor: ErrorExtractorId.STANDARD_MESSAGE,
  params: {
    ...BREVO_AUTH_PARAMS,
    domain: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only senders on this domain',
    },
    ip: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only senders using this dedicated IP',
    },
  },
  request: {
    ...BREVO_READ,
    url: (params) => brevoUrl('/senders', { domain: params.domain?.trim(), ip: params.ip?.trim() }),
  },
  transformResponse: async (response) => ({
    success: true,
    output: {
      senders: toArray(toRecord(await response.json()).senders).map((sender) =>
        pickBrevo(sender, BREVO_SENDER_PROPERTIES)
      ),
    },
  }),
  outputs: {
    senders: {
      type: 'array',
      description: 'Senders',
      items: { type: 'object', properties: BREVO_SENDER_PROPERTIES },
    },
  },
}
