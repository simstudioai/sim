import type {
  FoundryExecuteQueryParams,
  FoundryExecuteQueryResponse,
} from '@/tools/palantir_foundry/types'
import {
  FOUNDRY_ERROR_EXTRACTOR,
  foundryAuthParams,
  foundryOAuth,
  foundryUrl,
  foundryWritePost,
  ontologyParam,
  ontologyPath,
  optionalJsonObject,
  readRecord,
  segment,
} from '@/tools/palantir_foundry/utils'
import type { ToolConfig } from '@/tools/types'

export const palantirFoundryExecuteQueryTool: ToolConfig<
  FoundryExecuteQueryParams,
  FoundryExecuteQueryResponse
> = {
  id: 'palantir_foundry_execute_query',
  name: 'Palantir Foundry Execute Query',
  description: 'Run a published Foundry query function and return its result.',
  version: '1.0.0',
  effect: 'write',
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
    parameters: {
      type: 'json',
      required: false,
      visibility: 'user-or-llm',
      description: 'Query parameters keyed by parameter ID',
    },
    version: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Query version; defaults to the most recently published one',
    },
  },
  request: {
    ...foundryWritePost,
    url: (params) =>
      foundryUrl(
        params.instanceUrl,
        `${ontologyPath(params)}/queries/${segment(params.queryName, 'queryName')}/execute`,
        { version: params.version?.trim() }
      ),
    body: (params) => ({ parameters: optionalJsonObject(params.parameters, 'parameters') ?? {} }),
  },
  transformResponse: async (response) => {
    return { success: true, output: { value: (await readRecord(response)).value ?? null } }
  },
  outputs: {
    value: { type: 'json', description: 'Value the query returned', nullable: true },
  },
}
