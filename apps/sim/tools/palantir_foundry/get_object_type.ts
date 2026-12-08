import { OBJECT_TYPE_PROPERTIES, PROPERTY_PROPERTIES } from '@/tools/palantir_foundry/outputs'
import type {
  FoundryGetObjectTypeParams,
  FoundryGetObjectTypeResponse,
} from '@/tools/palantir_foundry/types'
import {
  FOUNDRY_ERROR_EXTRACTOR,
  foundryAuthParams,
  foundryGet,
  foundryOAuth,
  foundryUrl,
  mapObjectType,
  mapProperties,
  objectTypeParam,
  objectTypePath,
  ontologyParam,
  readRecord,
} from '@/tools/palantir_foundry/utils'
import type { ToolConfig } from '@/tools/types'

export const palantirFoundryGetObjectTypeTool: ToolConfig<
  FoundryGetObjectTypeParams,
  FoundryGetObjectTypeResponse
> = {
  id: 'palantir_foundry_get_object_type',
  name: 'Palantir Foundry Get Object Type',
  description: 'Get one Foundry object type with every property and its data type.',
  version: '1.0.0',
  effect: 'read',
  oauth: foundryOAuth,
  errorExtractor: FOUNDRY_ERROR_EXTRACTOR,
  params: {
    ...foundryAuthParams,
    ontology: ontologyParam,
    objectType: objectTypeParam,
  },
  request: {
    ...foundryGet,
    url: (params) => foundryUrl(params.instanceUrl, objectTypePath(params)),
  },
  transformResponse: async (response) => {
    const row = await readRecord(response)
    return {
      success: true,
      output: { objectType: { ...mapObjectType(row), properties: mapProperties(row) } },
    }
  },
  outputs: {
    objectType: {
      type: 'object',
      description: 'Object type',
      properties: {
        ...OBJECT_TYPE_PROPERTIES,
        properties: {
          type: 'array',
          description: 'Properties of the object type',
          items: { type: 'object', properties: PROPERTY_PROPERTIES },
        },
      },
    },
  },
}
