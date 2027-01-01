import { ErrorExtractorId } from '@/tools/error-extractors'
import type { LookerGetModelParams, LookerGetModelResponse } from '@/tools/looker/types'
import {
  LOOKER_MODEL_PROPERTIES,
  lookerAuthParams,
  lookerOAuth,
  lookerReadRequest,
  lookerSegment,
  lookerUrl,
  mapLookerModel,
  readLookerRecord,
} from '@/tools/looker/utils'
import type { ToolConfig } from '@/tools/types'

/** @see https://docs.cloud.google.com/looker/docs/reference/looker-api/latest/methods/LookmlModel/lookml_model */
export const lookerGetModelTool: ToolConfig<LookerGetModelParams, LookerGetModelResponse> = {
  id: 'looker_get_model',
  name: 'Looker Get LookML Model',
  description: 'Read a LookML model, its project and connections, and the Explores it offers',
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
  },
  request: {
    ...lookerReadRequest,
    url: (params) =>
      lookerUrl(
        params.instanceUrl,
        `/lookml_models/${lookerSegment(params.modelName, 'Model name')}`
      ),
  },
  transformResponse: async (response) => ({
    success: true,
    output: { model: mapLookerModel(await readLookerRecord(response)) },
  }),
  outputs: {
    model: { type: 'object', description: 'The model', properties: LOOKER_MODEL_PROPERTIES },
  },
}
