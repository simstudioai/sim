import { ErrorExtractorId } from '@/tools/error-extractors'
import type { LookerGetExploreParams, LookerGetExploreResponse } from '@/tools/looker/types'
import {
  LOOKER_EXPLORE_PROPERTIES,
  lookerAuthParams,
  lookerOAuth,
  lookerReadRequest,
  lookerSegment,
  lookerUrl,
  mapLookerExplore,
  readLookerRecord,
} from '@/tools/looker/utils'
import type { ToolConfig } from '@/tools/types'

/** @see https://docs.cloud.google.com/looker/docs/reference/looker-api/latest/methods/LookmlModel/lookml_model_explore */
export const lookerGetExploreTool: ToolConfig<LookerGetExploreParams, LookerGetExploreResponse> = {
  id: 'looker_get_explore',
  name: 'Looker Get Explore',
  description:
    "Read an Explore's dimensions, measures, filters, and parameters, to know which field names a query can use",
  version: '1.0.0',
  effect: 'read',
  errorExtractor: ErrorExtractorId.STANDARD_MESSAGE,
  oauth: lookerOAuth,
  params: {
    ...lookerAuthParams,
    modelName: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'LookML model name, such as "thelook"',
    },
    exploreName: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Explore name, such as "orders"',
    },
  },
  request: {
    ...lookerReadRequest,
    url: (params) =>
      lookerUrl(
        params.instanceUrl,
        `/lookml_models/${lookerSegment(params.modelName, 'Model name')}/explores/${lookerSegment(params.exploreName, 'Explore name')}`
      ),
  },
  transformResponse: async (response) => ({
    success: true,
    output: { explore: mapLookerExplore(await readLookerRecord(response)) },
  }),
  outputs: {
    explore: { type: 'object', description: 'The Explore', properties: LOOKER_EXPLORE_PROPERTIES },
  },
}
