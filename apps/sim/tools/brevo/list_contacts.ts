import { toNumberOrNull } from '@sim/utils/coerce'
import { toArray, toRecord } from '@sim/utils/object'
import { BREVO_CONTACT_PROPERTIES, BREVO_PAGE_COUNT_OUTPUT } from '@/tools/brevo/outputs'
import type { BrevoContactsPageResponse, BrevoListContactsParams } from '@/tools/brevo/types'
import {
  BREVO_AUTH_PARAMS,
  BREVO_OAUTH,
  BREVO_READ,
  brevoPageParams,
  brevoPageQuery,
  brevoUrl,
  pickBrevo,
} from '@/tools/brevo/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import { parseIntegerParam } from '@/tools/shared/integer-param'
import type { ToolConfig } from '@/tools/types'

/** https://developers.brevo.com/reference/get-contacts */
export const brevoListContactsTool: ToolConfig<BrevoListContactsParams, BrevoContactsPageResponse> =
  {
    id: 'brevo_list_contacts',
    name: 'Brevo List Contacts',
    description:
      'List contacts, newest first, one page at a time. Filter by segment, by creation or change date, or by an attribute value.',
    version: '1.0.0',
    effect: 'read',
    oauth: BREVO_OAUTH,
    errorExtractor: ErrorExtractorId.STANDARD_MESSAGE,
    params: {
      ...BREVO_AUTH_PARAMS,
      segmentId: {
        type: 'number',
        required: false,
        visibility: 'user-or-llm',
        description: 'Only contacts in this segment',
      },
      modifiedSince: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description:
          'Only contacts changed after this date-time, such as 2026-01-31T09:00:00.000+01:00',
      },
      createdSince: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description:
          'Only contacts created after this date-time, such as 2026-01-31T09:00:00.000+01:00',
      },
      filter: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description:
          'Attribute filter using the equals operator, such as equals(FIRSTNAME,"Ada") or equals(COUNTRY,"USA")',
      },
      ...brevoPageParams(50, 1000),
    },
    request: {
      ...BREVO_READ,
      url: (params) =>
        brevoUrl('/contacts', {
          segmentId: parseIntegerParam(params.segmentId, 'segmentId', { min: 1 }),
          modifiedSince: params.modifiedSince?.trim(),
          createdSince: params.createdSince?.trim(),
          filter: params.filter?.trim(),
          ...brevoPageQuery(params, 1000),
        }),
    },
    transformResponse: async (response) => {
      const data = toRecord(await response.json())
      return {
        success: true,
        output: {
          contacts: toArray(data.contacts).map((contact) =>
            pickBrevo(contact, BREVO_CONTACT_PROPERTIES)
          ),
          count: toNumberOrNull(data.count),
        },
      }
    },
    outputs: {
      contacts: {
        type: 'array',
        description: 'Contacts on this page',
        items: { type: 'object', properties: BREVO_CONTACT_PROPERTIES },
      },
      count: BREVO_PAGE_COUNT_OUTPUT,
    },
  }
