import { toRecord } from '@sim/utils/object'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { FamulorGetCampaignParams, FamulorGetCampaignResponse } from '@/tools/famulor/types'
import {
  FAMULOR_AUTH_PARAMS,
  FAMULOR_CAMPAIGN_OUTPUT_PROPERTIES,
  FAMULOR_OAUTH,
  FAMULOR_READ_RETRY,
  famulorHeaders,
  famulorUrl,
  mapFamulorCampaign,
} from '@/tools/famulor/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const famulorGetCampaignTool: ToolConfig<
  FamulorGetCampaignParams,
  FamulorGetCampaignResponse
> = {
  id: 'famulor_get_campaign',
  name: 'Famulor Get Campaign',
  description: 'Get one Famulor campaign by ID, including its total number of leads.',
  version: '1.0.0',
  effect: 'read',
  oauth: FAMULOR_OAUTH,
  errorExtractor: ErrorExtractorId.NESTED_ERROR_OBJECT,

  params: {
    ...FAMULOR_AUTH_PARAMS,
    campaignId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'ID of the campaign',
    },
  },

  request: {
    url: (params) =>
      famulorUrl(params, `/campaigns/${safeUrlPathSegment(params.campaignId, 'campaignId')}`),
    method: 'GET',
    headers: (params) => famulorHeaders(params.accessToken),
    retry: FAMULOR_READ_RETRY,
  },

  transformResponse: async (response) => {
    const body = toRecord(await response.json())
    return { success: true, output: { campaign: mapFamulorCampaign(body.data) } }
  },

  outputs: {
    campaign: {
      type: 'object',
      description: 'The campaign',
      properties: FAMULOR_CAMPAIGN_OUTPUT_PROPERTIES,
    },
  },
}
