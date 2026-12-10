import {
  CUSTOM_QUERY_OUTPUTS,
  CUSTOM_QUERY_PARAMS,
  customQueryBody,
  customQueryOutput,
} from '@/tools/autodesk/graphql'
import {
  AUTODESK_ACCESS_TOKEN_PARAM,
  AUTODESK_REGION_PARAM,
  AUTODESK_USER_OAUTH,
} from '@/tools/autodesk/shared'
import type {
  AecCustomQueryParams,
  AecCustomQueryResponse,
} from '@/tools/autodesk_aec_data_model/types'
import {
  AEC_DATA_MODEL_GRAPHQL_URL,
  aecHeaders,
  readAecGraphQl,
} from '@/tools/autodesk_aec_data_model/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig } from '@/tools/types'

/**
 * Runs any GraphQL document against the AEC Data Model. A document can hold mutations (extension
 * properties, extension element groups), so the tool is a write.
 */
export const autodeskAecDataModelCustomQueryTool: ToolConfig<
  AecCustomQueryParams,
  AecCustomQueryResponse
> = {
  id: 'autodesk_aec_data_model_custom_query',
  name: 'Autodesk AEC Data Model Custom Query',
  description:
    'Run a custom GraphQL query or mutation against the AEC Data Model API with optional variables.',
  version: '1.0.0',
  effect: 'write',
  oauth: AUTODESK_USER_OAUTH,

  params: {
    accessToken: AUTODESK_ACCESS_TOKEN_PARAM,
    region: AUTODESK_REGION_PARAM,
    ...CUSTOM_QUERY_PARAMS,
  },

  request: {
    url: AEC_DATA_MODEL_GRAPHQL_URL,
    method: 'POST',
    headers: aecHeaders,
    body: customQueryBody,
  },
  errorExtractor: ErrorExtractorId.AUTODESK_ERRORS,

  transformResponse: async (response) => ({
    success: true,
    output: customQueryOutput(await readAecGraphQl(response)),
  }),

  outputs: CUSTOM_QUERY_OUTPUTS,
}
