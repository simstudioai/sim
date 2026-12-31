import { toStringOrNull } from '@sim/utils/coerce'
import { toArray, toRecord } from '@sim/utils/object'
import { duoRequest } from '@/tools/duo/request'
import type { DuoGetEffectivePolicyParams } from '@/tools/duo/types'
import { DUO_AUTH_PARAMS, DUO_OAUTH, duoText, readDuoRecord } from '@/tools/duo/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig, ToolResponse } from '@/tools/types'

export const duoGetEffectivePolicyTool: ToolConfig<DuoGetEffectivePolicyParams, ToolResponse> = {
  id: 'duo_get_effective_policy',
  name: 'Duo Get Effective Policy',
  description:
    'Work out the settings that apply when one user signs in to one application, and which policy each comes from.',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: ErrorExtractorId.DUO_ERRORS,
  oauth: DUO_OAUTH,
  params: {
    ...DUO_AUTH_PARAMS,
    userId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Duo user ID, starting with DU',
    },
    integrationKey: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Integration key of the application',
    },
  },
  request: duoRequest('GET', (params) => ({
    path: '/admin/v2/policies/calculate',
    query: {
      user_id: duoText(params.userId, 'userId'),
      integration_key: duoText(params.integrationKey, 'integrationKey'),
    },
  })),
  transformResponse: async (response) => {
    const record = await readDuoRecord(response)
    return {
      success: true,
      output: {
        sections: toRecord(record.sections),
        sourcePolicies: toArray(record.source_policies).map((entry) => {
          const policy = toRecord(entry)
          return {
            policyKey: toStringOrNull(policy.policy_key),
            name: toStringOrNull(policy.policy_name),
            type: toStringOrNull(policy.policy_type),
          }
        }),
      },
    }
  },
  outputs: {
    sections: {
      type: 'json',
      description:
        'Settings by section, each with source_policy_key naming the policy it came from',
    },
    sourcePolicies: {
      type: 'array',
      description: 'Policies combined, highest precedence first',
      items: {
        type: 'object',
        properties: {
          policyKey: { type: 'string', description: 'Policy key', nullable: true },
          name: { type: 'string', description: 'Name', nullable: true },
          type: { type: 'string', description: 'global, application, or group', nullable: true },
        },
      },
    },
  },
}
