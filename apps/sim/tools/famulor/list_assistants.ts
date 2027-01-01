import { toArray, toRecord } from '@sim/utils/object'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type {
  FamulorListAssistantsParams,
  FamulorListAssistantsResponse,
} from '@/tools/famulor/types'
import {
  FAMULOR_ASSISTANT_OUTPUT_PROPERTIES,
  FAMULOR_AUTH_PARAMS,
  FAMULOR_OAUTH,
  FAMULOR_PAGINATION_OUTPUT,
  FAMULOR_READ_RETRY,
  famulorHeaders,
  famulorUrl,
  mapFamulorAssistant,
  mapFamulorPagination,
  parseFamulorInteger,
} from '@/tools/famulor/utils'
import type { ToolConfig } from '@/tools/types'

export const famulorListAssistantsTool: ToolConfig<
  FamulorListAssistantsParams,
  FamulorListAssistantsResponse
> = {
  id: 'famulor_list_assistants',
  name: 'Famulor List Assistants',
  description: 'List the voice assistants in the Famulor workspace, newest first.',
  version: '1.0.0',
  effect: 'read',
  oauth: FAMULOR_OAUTH,
  errorExtractor: ErrorExtractorId.NESTED_ERROR_OBJECT,

  params: {
    ...FAMULOR_AUTH_PARAMS,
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
      famulorUrl(params, '/assistants', {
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
        assistants: toArray(body.data).map(mapFamulorAssistant),
        pagination: mapFamulorPagination(body),
      },
    }
  },

  outputs: {
    assistants: {
      type: 'array',
      description: 'Assistants on this page',
      items: { type: 'object', properties: FAMULOR_ASSISTANT_OUTPUT_PROPERTIES },
    },
    pagination: FAMULOR_PAGINATION_OUTPUT,
  },
}
