import { toBooleanFromInput } from '@sim/utils/coerce'
import { CONTACT_FIELD_PARAMS, contactFieldsBody } from '@/tools/brevo/contact_params'
import type { BrevoCreateContactParams, BrevoCreateContactResponse } from '@/tools/brevo/types'
import {
  BREVO_AUTH_PARAMS,
  BREVO_OAUTH,
  brevoBody,
  brevoJsonHeaders,
  brevoUrl,
  createdId,
} from '@/tools/brevo/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig } from '@/tools/types'

/** https://developers.brevo.com/reference/create-contact */
export const brevoCreateContactTool: ToolConfig<
  BrevoCreateContactParams,
  BrevoCreateContactResponse
> = {
  id: 'brevo_create_contact',
  name: 'Brevo Create Contact',
  description:
    'Create a contact from an email address, an SMS number (the SMS attribute) or an ext_id, optionally adding it to lists. With Update If Exists on, an existing contact is updated instead.',
  version: '1.0.0',
  effect: 'write',
  oauth: BREVO_OAUTH,
  errorExtractor: ErrorExtractorId.STANDARD_MESSAGE,
  params: {
    ...BREVO_AUTH_PARAMS,
    email: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Email address. Required unless an SMS attribute or extId is given',
    },
    ...CONTACT_FIELD_PARAMS,
    updateEnabled: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Update the contact if it already exists instead of failing (default false)',
    },
  },
  request: {
    url: () => brevoUrl('/contacts'),
    method: 'POST',
    headers: brevoJsonHeaders,
    body: (params) => {
      const body = brevoBody({
        email: params.email?.trim(),
        ...contactFieldsBody(params),
        updateEnabled: toBooleanFromInput(params.updateEnabled),
        getId: toBooleanFromInput(params.forceMerge) || undefined,
      })
      if (body.smtpBlacklistSender && body.updateEnabled !== true) {
        throw new Error('smtpBlacklistSender needs updateEnabled on Create Contact')
      }
      return body
    },
  },
  transformResponse: async (response, params) => {
    if (response.status === 204) {
      return { success: true, output: { id: null, updated: true } }
    }
    // A force merge returns the surviving contact's ID, which may belong to an existing contact.
    const merged = toBooleanFromInput(params?.forceMerge) === true
    return {
      success: true,
      output: { id: await createdId(response), updated: merged ? null : false },
    }
  },
  outputs: {
    id: {
      type: 'number',
      description:
        'ID of the new contact, or of the surviving contact after a force merge; null when an existing contact was updated',
      nullable: true,
    },
    updated: {
      type: 'boolean',
      description:
        'Whether an existing contact was updated instead of created; null after a force merge, where Brevo does not say which',
      nullable: true,
    },
  },
}
