import { VALIDATION_OUTPUT } from '@/tools/palantir_foundry/outputs'
import type {
  FoundryValidateActionParams,
  FoundryValidateActionResponse,
} from '@/tools/palantir_foundry/types'
import {
  FOUNDRY_ERROR_EXTRACTOR,
  foundryAuthParams,
  foundryOAuth,
  foundryReadPost,
  foundryUrl,
  mapValidation,
  ontologyParam,
  ontologyPath,
  optionalJsonObject,
  readRecord,
  segment,
} from '@/tools/palantir_foundry/utils'
import type { ToolConfig } from '@/tools/types'

export const palantirFoundryValidateActionTool: ToolConfig<
  FoundryValidateActionParams,
  FoundryValidateActionResponse
> = {
  id: 'palantir_foundry_validate_action',
  name: 'Palantir Foundry Validate Action',
  description:
    'Check whether a Foundry action would be accepted with the given parameters, without applying it.',
  version: '1.0.0',
  effect: 'read',
  oauth: foundryOAuth,
  errorExtractor: FOUNDRY_ERROR_EXTRACTOR,
  params: {
    ...foundryAuthParams,
    ontology: ontologyParam,
    actionType: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Action type API name, from List Action Types',
    },
    parameters: {
      type: 'json',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Action parameters keyed by parameter ID, e.g. {"workOrder":"WO-1042","priority":"HIGH"}',
    },
  },
  request: {
    ...foundryReadPost,
    url: (params) =>
      foundryUrl(
        params.instanceUrl,
        `${ontologyPath(params)}/actions/${segment(params.actionType, 'actionType')}/apply`
      ),
    body: (params) => ({
      parameters: optionalJsonObject(params.parameters, 'parameters') ?? {},
      options: { mode: 'VALIDATE_ONLY' },
    }),
  },
  transformResponse: async (response) => {
    const validation = mapValidation((await readRecord(response)).validation)
    if (!validation) throw new Error('Foundry returned no validation result')
    return { success: true, output: { valid: validation.result === 'VALID', validation } }
  },
  outputs: {
    valid: { type: 'boolean', description: 'Whether Foundry would accept the action' },
    validation: VALIDATION_OUTPUT,
  },
}
