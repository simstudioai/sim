import { DUO_INTEGRATION_PROPERTIES, mapDuoIntegration } from '@/tools/duo/records'
import { duoRequest } from '@/tools/duo/request'
import type { DuoGetIntegrationParams } from '@/tools/duo/types'
import { DUO_AUTH_PARAMS, DUO_OAUTH, readDuoRecord } from '@/tools/duo/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig, ToolResponse } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const duoGetIntegrationTool: ToolConfig<DuoGetIntegrationParams, ToolResponse> = {
  id: 'duo_get_integration',
  name: 'Duo Get Application',
  description:
    "Get one application's settings. Its secret key is never returned. Needs Grant applications.",
  version: '1.0.0',
  effect: 'read',
  errorExtractor: ErrorExtractorId.DUO_ERRORS,
  oauth: DUO_OAUTH,
  params: {
    ...DUO_AUTH_PARAMS,
    integrationKey: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Integration key of the application',
    },
  },
  request: duoRequest('GET', (params) => ({
    path: `/admin/v3/integrations/${safeUrlPathSegment(params.integrationKey, 'integrationKey')}`,
  })),
  transformResponse: async (response) => {
    const record = await readDuoRecord(response)
    return { success: true, output: { application: mapDuoIntegration(record) } }
  },
  outputs: {
    application: {
      type: 'object',
      description: 'The application',
      properties: DUO_INTEGRATION_PROPERTIES,
    },
  },
}
