import {
  CUSTOM_QUERY_OUTPUTS,
  CUSTOM_QUERY_PARAMS,
  customQueryBody,
  customQueryOutput,
} from '@/tools/autodesk/graphql'
import { AUTODESK_ACCESS_TOKEN_PARAM, AUTODESK_USER_OAUTH } from '@/tools/autodesk/shared'
import type {
  MfgCustomQueryParams,
  MfgCustomQueryResponse,
} from '@/tools/autodesk_manufacturing_data_model/types'
import {
  MFG_DATA_MODEL_GRAPHQL_URL,
  MFG_REGION_PARAM,
  mfgHeaders,
  readMfgGraphQl,
} from '@/tools/autodesk_manufacturing_data_model/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig } from '@/tools/types'

/**
 * Runs any GraphQL document against the Manufacturing Data Model v3. A document can hold
 * mutations (project, folder, and property-definition changes) or start background jobs
 * (derivatives, thumbnails, physical properties), so the tool is a write.
 */
export const autodeskManufacturingDataModelCustomQueryTool: ToolConfig<
  MfgCustomQueryParams,
  MfgCustomQueryResponse
> = {
  id: 'autodesk_manufacturing_data_model_custom_query',
  name: 'Autodesk Manufacturing Data Model Custom Query',
  description:
    'Run a custom GraphQL query or mutation against the Manufacturing Data Model v3 API with optional variables.',
  version: '1.0.0',
  effect: 'write',
  oauth: AUTODESK_USER_OAUTH,

  params: {
    accessToken: AUTODESK_ACCESS_TOKEN_PARAM,
    region: MFG_REGION_PARAM,
    ...CUSTOM_QUERY_PARAMS,
  },

  request: {
    url: MFG_DATA_MODEL_GRAPHQL_URL,
    method: 'POST',
    headers: mfgHeaders,
    body: customQueryBody,
  },
  errorExtractor: ErrorExtractorId.AUTODESK_ERRORS,

  transformResponse: async (response) => ({
    success: true,
    output: customQueryOutput(await readMfgGraphQl(response)),
  }),

  outputs: {
    ...CUSTOM_QUERY_OUTPUTS,
    pointValue: {
      ...CUSTOM_QUERY_OUTPUTS.pointValue,
      description:
        'Rate-limit points the query cost. The Manufacturing Data Model does not return this yet, so it is null until Autodesk adds it',
    },
  },
}
