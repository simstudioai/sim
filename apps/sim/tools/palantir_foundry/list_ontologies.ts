import { ONTOLOGY_PROPERTIES } from '@/tools/palantir_foundry/outputs'
import type {
  FoundryListOntologiesParams,
  FoundryListOntologiesResponse,
} from '@/tools/palantir_foundry/types'
import {
  FOUNDRY_ERROR_EXTRACTOR,
  foundryAuthParams,
  foundryGet,
  foundryOAuth,
  foundryUrl,
  mapOntology,
  readPage,
} from '@/tools/palantir_foundry/utils'
import type { ToolConfig } from '@/tools/types'

export const palantirFoundryListOntologiesTool: ToolConfig<
  FoundryListOntologiesParams,
  FoundryListOntologiesResponse
> = {
  id: 'palantir_foundry_list_ontologies',
  name: 'Palantir Foundry List Ontologies',
  description: 'List the ontologies the connected Foundry service user can access.',
  version: '1.0.0',
  effect: 'read',
  oauth: foundryOAuth,
  errorExtractor: FOUNDRY_ERROR_EXTRACTOR,
  params: {
    ...foundryAuthParams,
  },
  request: {
    ...foundryGet,
    url: (params) => foundryUrl(params.instanceUrl, '/ontologies'),
  },
  transformResponse: async (response) => {
    const { data } = await readPage(response)
    return { success: true, output: { ontologies: data.map(mapOntology) } }
  },
  outputs: {
    ontologies: {
      type: 'array',
      description: 'Accessible ontologies',
      items: { type: 'object', properties: ONTOLOGY_PROPERTIES },
    },
  },
}
