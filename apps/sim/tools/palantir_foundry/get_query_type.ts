import { QUERY_TYPE_PROPERTIES } from '@/tools/palantir_foundry/outputs'
import type {
  FoundryGetQueryTypeParams,
  FoundryGetQueryTypeResponse,
} from '@/tools/palantir_foundry/types'
import {
  FOUNDRY_ERROR_EXTRACTOR,
  foundryAuthParams,
  foundryGet,
  foundryOAuth,
  foundryUrl,
  mapQueryType,
  ontologyParam,
  ontologyPath,
  readRecord,
  segment,
} from '@/tools/palantir_foundry/utils'
import type { ToolConfig } from '@/tools/types'

export const palantirFoundryGetQueryTypeTool: ToolConfig<
  FoundryGetQueryTypeParams,
  FoundryGetQueryTypeResponse
> = {
  id: 'palantir_foundry_get_query_type',
  name: 'Palantir Foundry Get Query',
  description: 'Get one Foundry query function with its parameters and output type.',
  version: '1.0.0',
  effect: 'read',
  oauth: foundryOAuth,
  errorExtractor: FOUNDRY_ERROR_EXTRACTOR,
  params: {
    ...foundryAuthParams,
    ontology: ontologyParam,
    queryName: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Query API name, from List Queries',
    },
    version: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Query version; defaults to the most recently published one',
    },
  },
  request: {
    ...foundryGet,
    url: (params) =>
      foundryUrl(
        params.instanceUrl,
        `${ontologyPath(params)}/queryTypes/${segment(params.queryName, 'queryName')}`,
        { version: params.version?.trim() }
      ),
  },
  transformResponse: async (response) => {
    return { success: true, output: { queryType: mapQueryType(await readRecord(response)) } }
  },
  outputs: {
    queryType: { type: 'object', description: 'Query function', properties: QUERY_TYPE_PROPERTIES },
  },
}
