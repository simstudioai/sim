import { ACTION_TYPE_PROPERTIES } from '@/tools/palantir_foundry/outputs'
import type {
  FoundryGetActionTypeParams,
  FoundryGetActionTypeResponse,
} from '@/tools/palantir_foundry/types'
import {
  FOUNDRY_ERROR_EXTRACTOR,
  foundryAuthParams,
  foundryGet,
  foundryOAuth,
  foundryUrl,
  mapActionType,
  ontologyParam,
  ontologyPath,
  readRecord,
  segment,
} from '@/tools/palantir_foundry/utils'
import type { ToolConfig } from '@/tools/types'

export const palantirFoundryGetActionTypeTool: ToolConfig<
  FoundryGetActionTypeParams,
  FoundryGetActionTypeResponse
> = {
  id: 'palantir_foundry_get_action_type',
  name: 'Palantir Foundry Get Action Type',
  description: 'Get one Foundry action type with the parameters it takes.',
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
  },
  request: {
    ...foundryGet,
    url: (params) =>
      foundryUrl(
        params.instanceUrl,
        `${ontologyPath(params)}/actionTypes/${segment(params.actionType, 'actionType')}`
      ),
  },
  transformResponse: async (response) => {
    return { success: true, output: { actionType: mapActionType(await readRecord(response)) } }
  },
  outputs: {
    actionType: { type: 'object', description: 'Action type', properties: ACTION_TYPE_PROPERTIES },
  },
}
