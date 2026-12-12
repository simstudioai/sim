import { DUO_INTEGRATION_PROPERTIES, mapDuoIntegration } from '@/tools/duo/records'
import { duoRequest } from '@/tools/duo/request'
import type { DuoListIntegrationsParams } from '@/tools/duo/types'
import {
  DUO_AUTH_PARAMS,
  DUO_OAUTH,
  DUO_PAGE_OUTPUTS,
  duoPaging,
  readDuoPage,
} from '@/tools/duo/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig, ToolResponse } from '@/tools/types'

export const duoListIntegrationsTool: ToolConfig<DuoListIntegrationsParams, ToolResponse> = {
  id: 'duo_list_integrations',
  name: 'Duo List Applications',
  description:
    'List the applications protected by Duo and their settings. Secret keys are never returned.',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: ErrorExtractorId.DUO_ERRORS,
  oauth: DUO_OAUTH,
  params: {
    ...DUO_AUTH_PARAMS,
    limit: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Records per page, 1 to 500 (default: 100)',
    },
    offset: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Offset to start from, taken from nextOffset of the previous page',
    },
  },
  request: duoRequest('GET', (params) => ({
    path: '/admin/v3/integrations',
    query: duoPaging(params, 500),
  })),
  transformResponse: async (response) => {
    const { items, nextOffset, totalObjects } = await readDuoPage(response)
    return {
      success: true,
      output: { applications: items.map(mapDuoIntegration), nextOffset, totalObjects },
    }
  },
  outputs: {
    applications: {
      type: 'array',
      description: 'Applications',
      items: { type: 'object', properties: DUO_INTEGRATION_PROPERTIES },
    },
    ...DUO_PAGE_OUTPUTS,
  },
}
