import { toBooleanFromInput } from '@sim/utils/coerce'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { LookerListModelsParams, LookerListModelsResponse } from '@/tools/looker/types'
import {
  LOOKER_MODEL_PROPERTIES,
  lookerAuthParams,
  lookerOAuth,
  lookerPageParams,
  lookerPageQuery,
  lookerReadRequest,
  lookerUrl,
  mapLookerModel,
  readLookerRecords,
} from '@/tools/looker/utils'
import type { ToolConfig } from '@/tools/types'

/** @see https://docs.cloud.google.com/looker/docs/reference/looker-api/latest/methods/LookmlModel/all_lookml_models */
export const lookerListModelsTool: ToolConfig<LookerListModelsParams, LookerListModelsResponse> = {
  id: 'looker_list_models',
  name: 'Looker List LookML Models',
  description: 'List LookML models and the Explores each one offers for querying',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: ErrorExtractorId.STANDARD_MESSAGE,
  oauth: lookerOAuth,
  params: {
    ...lookerAuthParams,
    limit: lookerPageParams.limit,
    offset: lookerPageParams.offset,
    excludeEmpty: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Leave out models with no Explores',
    },
    excludeHidden: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Leave out hidden Explores',
    },
    includeInternal: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Include built-in models such as System Activity',
    },
    includeSelfService: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Include self-service models',
    },
  },
  request: {
    ...lookerReadRequest,
    url: (params) => {
      const { limit, offset } = lookerPageQuery(params)
      return lookerUrl(params.instanceUrl, '/lookml_models', {
        limit,
        offset,
        exclude_empty: toBooleanFromInput(params.excludeEmpty),
        exclude_hidden: toBooleanFromInput(params.excludeHidden),
        include_internal: toBooleanFromInput(params.includeInternal),
        include_self_service: toBooleanFromInput(params.includeSelfService),
      })
    },
  },
  transformResponse: async (response) => {
    const models = (await readLookerRecords(response)).map(mapLookerModel)
    return { success: true, output: { models, count: models.length } }
  },
  outputs: {
    models: {
      type: 'array',
      description: 'LookML models',
      items: { type: 'object', properties: LOOKER_MODEL_PROPERTIES },
    },
    count: { type: 'number', description: 'Number of models on this page' },
  },
}
