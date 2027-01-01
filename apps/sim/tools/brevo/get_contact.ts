import { isRecordLike, toRecord } from '@sim/utils/object'
import { IDENTIFIER_TYPE_PARAM, identifierTypeQuery } from '@/tools/brevo/contact_params'
import {
  BREVO_CONTACT_PROPERTIES,
  BREVO_CONTACT_STATISTICS_PROPERTIES,
} from '@/tools/brevo/outputs'
import type { BrevoContactResponse, BrevoGetContactParams } from '@/tools/brevo/types'
import {
  BREVO_AUTH_PARAMS,
  BREVO_OAUTH,
  BREVO_READ,
  brevoSegment,
  brevoUrl,
  pickBrevo,
} from '@/tools/brevo/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig } from '@/tools/types'

/** https://developers.brevo.com/reference/get-contact-info */
export const brevoGetContactTool: ToolConfig<BrevoGetContactParams, BrevoContactResponse> = {
  id: 'brevo_get_contact',
  name: 'Brevo Get Contact',
  description:
    'Get a contact by email, contact ID, SMS number or ext_id, with its attributes, lists and campaign activity (sends, opens, clicks, bounces, unsubscriptions).',
  version: '1.0.0',
  effect: 'read',
  oauth: BREVO_OAUTH,
  errorExtractor: ErrorExtractorId.STANDARD_MESSAGE,
  params: {
    ...BREVO_AUTH_PARAMS,
    identifier: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Email address, contact ID, SMS number or ext_id of the contact',
    },
    identifierType: IDENTIFIER_TYPE_PARAM,
    startDate: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only campaign activity from this date (YYYY-MM-DD); requires endDate',
    },
    endDate: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only campaign activity up to this date (YYYY-MM-DD); requires startDate',
    },
  },
  request: {
    ...BREVO_READ,
    url: (params) => {
      const startDate = params.startDate?.trim() || undefined
      const endDate = params.endDate?.trim() || undefined
      if (Boolean(startDate) !== Boolean(endDate)) {
        throw new Error('Give startDate and endDate together')
      }
      return brevoUrl(`/contacts/${brevoSegment(params.identifier, 'identifier')}`, {
        identifierType: identifierTypeQuery(params.identifierType),
        startDate,
        endDate,
      })
    },
  },
  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: {
        contact: pickBrevo(data, BREVO_CONTACT_PROPERTIES),
        statistics: isRecordLike(data.statistics)
          ? pickBrevo(data.statistics, BREVO_CONTACT_STATISTICS_PROPERTIES)
          : null,
      },
    }
  },
  outputs: {
    contact: { type: 'json', description: 'The contact', properties: BREVO_CONTACT_PROPERTIES },
    statistics: {
      type: 'json',
      description: 'Campaign activity of the contact',
      nullable: true,
      properties: BREVO_CONTACT_STATISTICS_PROPERTIES,
    },
  },
}
