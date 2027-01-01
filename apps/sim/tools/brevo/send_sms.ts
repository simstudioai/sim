import { toBooleanFromInput, toNumberOrNull, toStringOrNull } from '@sim/utils/coerce'
import { toRecord } from '@sim/utils/object'
import type { BrevoSendSmsParams, BrevoSendSmsResponse } from '@/tools/brevo/types'
import {
  BREVO_AUTH_PARAMS,
  BREVO_OAUTH,
  brevoBody,
  brevoJsonHeaders,
  brevoList,
  brevoUrl,
} from '@/tools/brevo/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import { parseIntegerParam } from '@/tools/shared/integer-param'
import { parseJsonObjectParam } from '@/tools/shared/json-param'
import type { ToolConfig } from '@/tools/types'

/** https://developers.brevo.com/reference/send-transac-sms */
export const brevoSendSmsTool: ToolConfig<BrevoSendSmsParams, BrevoSendSmsResponse> = {
  id: 'brevo_send_sms',
  name: 'Brevo Send SMS',
  description:
    'Send a transactional or marketing SMS to one mobile number, from text or an SMS template. Uses SMS credits; text over 160 characters is sent as several messages.',
  version: '1.0.0',
  effect: 'write',
  oauth: BREVO_OAUTH,
  errorExtractor: ErrorExtractorId.STANDARD_MESSAGE,
  params: {
    ...BREVO_AUTH_PARAMS,
    sender: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Sender name: up to 11 letters and digits, or a number of up to 15 digits',
    },
    recipient: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Mobile number with country code, such as +33612345678',
    },
    content: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Message text. Give content or templateId',
    },
    templateId: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'ID of the SMS template to send instead of content',
    },
    params: {
      type: 'json',
      required: false,
      visibility: 'user-or-llm',
      description: 'Values for the template placeholders, such as {"FNAME": "Joe"}',
    },
    type: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'transactional (default) or marketing. A message with a STOP code is sent as marketing',
    },
    tag: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Tags for the message, comma-separated (up to 10)',
    },
    webUrl: {
      type: 'string',
      required: false,
      visibility: 'user-only',
      description: 'Webhook URL Brevo calls for each event on the message, such as delivered',
    },
    unicodeEnabled: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Send the text as unicode, for characters outside the GSM alphabet (default false)',
    },
    organisationPrefix: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Brand name added before the text, recommended by U.S. carriers',
    },
  },
  request: {
    url: () => brevoUrl('/transactionalSMS/sms'),
    method: 'POST',
    headers: brevoJsonHeaders,
    body: (params) => {
      const templateId = parseIntegerParam(params.templateId, 'templateId', { min: 1 })
      const content = params.content?.trim() ? params.content : undefined
      if ((templateId === undefined) === (content === undefined)) {
        throw new Error('Give either content or templateId')
      }
      const type = params.type?.trim()
      if (type && type !== 'transactional' && type !== 'marketing') {
        throw new Error('type must be transactional or marketing')
      }
      const tags = brevoList(params.tag, 'tag')
      return brevoBody({
        sender: params.sender.trim(),
        recipient: params.recipient.trim(),
        content,
        templateId,
        params:
          templateId !== undefined ? parseJsonObjectParam(params.params, 'params') : undefined,
        type: type || undefined,
        tag: tags && tags.length === 1 ? tags[0] : tags,
        webUrl: params.webUrl?.trim(),
        unicodeEnabled: toBooleanFromInput(params.unicodeEnabled),
        organisationPrefix: params.organisationPrefix?.trim(),
      })
    },
  },
  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: {
        messageId: toNumberOrNull(data.messageId),
        reference: toStringOrNull(data.reference),
        smsCount: toNumberOrNull(data.smsCount),
        usedCredits: toNumberOrNull(data.usedCredits),
        remainingCredits: toNumberOrNull(data.remainingCredits),
      },
    }
  },
  outputs: {
    messageId: { type: 'number', description: 'Message ID', nullable: true },
    reference: { type: 'string', description: 'Message reference', nullable: true },
    smsCount: {
      type: 'number',
      description: 'Number of SMS the text was split into',
      nullable: true,
    },
    usedCredits: { type: 'number', description: 'SMS credits used', nullable: true },
    remainingCredits: { type: 'number', description: 'SMS credits left', nullable: true },
  },
}
