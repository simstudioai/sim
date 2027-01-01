import { toRecord } from '@sim/utils/object'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { FamulorGetAssistantParams, FamulorGetAssistantResponse } from '@/tools/famulor/types'
import {
  FAMULOR_ASSISTANT_OUTPUT_PROPERTIES,
  FAMULOR_AUTH_PARAMS,
  FAMULOR_OAUTH,
  FAMULOR_READ_RETRY,
  famulorHeaders,
  famulorUrl,
  mapFamulorAssistant,
} from '@/tools/famulor/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const famulorGetAssistantTool: ToolConfig<
  FamulorGetAssistantParams,
  FamulorGetAssistantResponse
> = {
  id: 'famulor_get_assistant',
  name: 'Famulor Get Assistant',
  description: 'Get the configuration of one Famulor voice assistant by ID.',
  version: '1.0.0',
  effect: 'read',
  oauth: FAMULOR_OAUTH,
  errorExtractor: ErrorExtractorId.NESTED_ERROR_OBJECT,

  params: {
    ...FAMULOR_AUTH_PARAMS,
    assistantId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'ID of the assistant',
    },
  },

  request: {
    url: (params) =>
      famulorUrl(params, `/assistants/${safeUrlPathSegment(params.assistantId, 'assistantId')}`),
    method: 'GET',
    headers: (params) => famulorHeaders(params.accessToken),
    retry: FAMULOR_READ_RETRY,
  },

  transformResponse: async (response) => {
    const body = toRecord(await response.json())
    return { success: true, output: { assistant: mapFamulorAssistant(body.data) } }
  },

  outputs: {
    assistant: {
      type: 'object',
      description: 'The assistant',
      properties: FAMULOR_ASSISTANT_OUTPUT_PROPERTIES,
    },
  },
}
