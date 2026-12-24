import { toArray, toRecord } from '@sim/utils/object'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type {
  FamulorListPhoneNumbersParams,
  FamulorListPhoneNumbersResponse,
} from '@/tools/famulor/types'
import {
  FAMULOR_AUTH_PARAMS,
  FAMULOR_OAUTH,
  FAMULOR_PAGINATION_OUTPUT,
  FAMULOR_PHONE_NUMBER_OUTPUT_PROPERTIES,
  FAMULOR_READ_RETRY,
  famulorHeaders,
  famulorUrl,
  mapFamulorPagination,
  mapFamulorPhoneNumber,
  optionalText,
  parseFamulorInteger,
} from '@/tools/famulor/utils'
import type { ToolConfig } from '@/tools/types'

export const famulorListPhoneNumbersTool: ToolConfig<
  FamulorListPhoneNumbersParams,
  FamulorListPhoneNumbersResponse
> = {
  id: 'famulor_list_phone_numbers',
  name: 'Famulor List Phone Numbers',
  description: 'List the phone numbers of the Famulor workspace, newest first.',
  version: '1.0.0',
  effect: 'read',
  oauth: FAMULOR_OAUTH,
  errorExtractor: ErrorExtractorId.NESTED_ERROR_OBJECT,

  params: {
    ...FAMULOR_AUTH_PARAMS,
    assistantId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only numbers assigned to this assistant',
    },
    status: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'active, pending, released, or suspended',
    },
    country: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'ISO-2 country code, e.g. DE',
    },
    limit: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Results per page, from 1 to 200. Defaults to 50',
    },
    offset: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Number of results to skip. Defaults to 0',
    },
  },

  request: {
    url: (params) =>
      famulorUrl(params, '/phone-numbers', {
        assistant_id: optionalText(params.assistantId),
        status: optionalText(params.status),
        country: optionalText(params.country),
        limit: parseFamulorInteger(params.limit, 'Limit', { min: 1, max: 200 }),
        offset: parseFamulorInteger(params.offset, 'Offset', { min: 0 }),
      }),
    method: 'GET',
    headers: (params) => famulorHeaders(params.accessToken),
    retry: FAMULOR_READ_RETRY,
  },

  transformResponse: async (response) => {
    const body = toRecord(await response.json())
    return {
      success: true,
      output: {
        phoneNumbers: toArray(body.data).map(mapFamulorPhoneNumber),
        pagination: mapFamulorPagination(body),
      },
    }
  },

  outputs: {
    phoneNumbers: {
      type: 'array',
      description: 'Phone numbers on this page',
      items: { type: 'object', properties: FAMULOR_PHONE_NUMBER_OUTPUT_PROPERTIES },
    },
    pagination: FAMULOR_PAGINATION_OUTPUT,
  },
}
