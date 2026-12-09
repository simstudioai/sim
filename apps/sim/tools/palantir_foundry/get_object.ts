import type {
  FoundryGetObjectParams,
  FoundryGetObjectResponse,
} from '@/tools/palantir_foundry/types'
import {
  FOUNDRY_ERROR_EXTRACTOR,
  foundryAuthParams,
  foundryGet,
  foundryOAuth,
  foundryUrl,
  names,
  objectPath,
  objectTypeParam,
  ontologyParam,
  primaryKeyParam,
  readRecord,
  selectParam,
} from '@/tools/palantir_foundry/utils'
import type { ToolConfig } from '@/tools/types'

export const palantirFoundryGetObjectTool: ToolConfig<
  FoundryGetObjectParams,
  FoundryGetObjectResponse
> = {
  id: 'palantir_foundry_get_object',
  name: 'Palantir Foundry Get Object',
  description: 'Get one Foundry object by its primary key.',
  version: '1.0.0',
  effect: 'read',
  oauth: foundryOAuth,
  errorExtractor: FOUNDRY_ERROR_EXTRACTOR,
  params: {
    ...foundryAuthParams,
    ontology: ontologyParam,
    objectType: objectTypeParam,
    primaryKey: primaryKeyParam,
    select: selectParam,
  },
  request: {
    ...foundryGet,
    url: (params) =>
      foundryUrl(params.instanceUrl, objectPath(params), { select: names(params.select) }),
  },
  transformResponse: async (response) => {
    return { success: true, output: { object: await readRecord(response) } }
  },
  outputs: {
    object: {
      type: 'json',
      description: 'Object keyed by property API name; properties with no value are absent',
    },
  },
}
