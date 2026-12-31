import { DUO_POLICY_PROPERTIES, mapDuoPolicy } from '@/tools/duo/records'
import { duoRequest } from '@/tools/duo/request'
import type { DuoGetPolicyParams } from '@/tools/duo/types'
import { DUO_AUTH_PARAMS, DUO_OAUTH, readDuoRecord } from '@/tools/duo/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig, ToolResponse } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const duoGetPolicyTool: ToolConfig<DuoGetPolicyParams, ToolResponse> = {
  id: 'duo_get_policy',
  name: 'Duo Get Policy',
  description: 'Get one policy with its settings. Use global for the global policy.',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: ErrorExtractorId.DUO_ERRORS,
  oauth: DUO_OAUTH,
  params: {
    ...DUO_AUTH_PARAMS,
    policyKey: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Policy key, or global',
    },
  },
  request: duoRequest('GET', (params) => ({
    path: `/admin/v2/policies/${safeUrlPathSegment(params.policyKey, 'policyKey')}`,
  })),
  transformResponse: async (response) => {
    const record = await readDuoRecord(response)
    return { success: true, output: { policy: mapDuoPolicy(record) } }
  },
  outputs: {
    policy: {
      type: 'object',
      description: 'The policy',
      properties: DUO_POLICY_PROPERTIES,
    },
  },
}
