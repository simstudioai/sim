import { toRecord } from '@sim/utils/object'
import { FRESHSERVICE_CHANGE_PROPERTIES } from '@/tools/freshservice/outputs'
import type {
  FreshserviceChangeResponse,
  FreshserviceGetChangeParams,
} from '@/tools/freshservice/types'
import {
  FRESHSERVICE_AUTH_PARAMS,
  FRESHSERVICE_ERROR_EXTRACTOR,
  FRESHSERVICE_OAUTH,
  FRESHSERVICE_READ,
  freshserviceId,
  freshserviceUrl,
  mapFreshservice,
} from '@/tools/freshservice/utils'
import type { ToolConfig } from '@/tools/types'

export const freshserviceGetChangeTool: ToolConfig<
  FreshserviceGetChangeParams,
  FreshserviceChangeResponse
> = {
  id: 'freshservice_get_change',
  name: 'Freshservice Get Change',
  description: 'Read a change by ID.',
  version: '1.0.0',
  effect: 'read',
  oauth: FRESHSERVICE_OAUTH,
  errorExtractor: FRESHSERVICE_ERROR_EXTRACTOR,
  params: {
    ...FRESHSERVICE_AUTH_PARAMS,
    changeId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Change ID',
    },
  },
  request: {
    ...FRESHSERVICE_READ,
    url: (params) =>
      freshserviceUrl(params.domain, `/changes/${freshserviceId(params.changeId, 'changeId')}`),
  },
  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: { change: mapFreshservice(data.change, FRESHSERVICE_CHANGE_PROPERTIES) },
    }
  },
  outputs: {
    change: {
      type: 'object',
      description: 'The change',
      properties: FRESHSERVICE_CHANGE_PROPERTIES,
    },
  },
}
