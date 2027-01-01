import type { BrexGetTripParams, BrexGetTripResponse } from '@/tools/brex/types'
import { BREX_TRIP_OUTPUTS } from '@/tools/brex/types'
import { BREX_API_BASE, buildBrexHeaders, mapBrexTrip, parseBrexJson } from '@/tools/brex/utils'
import { BREX_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const brexGetTripTool: ToolConfig<BrexGetTripParams, BrexGetTripResponse> = {
  id: 'brex_get_trip',
  name: 'Brex Get Trip',
  description: 'Get a Brex Travel trip by its ID, including its traveler, status, and dates',
  version: '1.0.0',
  effect: 'read',
  oauth: BREX_CREDENTIAL_OAUTH,

  params: {
    apiKey: {
      type: 'string',
      required: true,
      visibility: 'user-only',
      description: 'Brex user token (generated from Developer Settings in the Brex dashboard)',
    },
    tripId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'ID of the trip to fetch',
    },
  },

  request: {
    url: (params) => `${BREX_API_BASE}/v1/trips/${safeUrlPathSegment(params.tripId, 'tripId')}`,
    method: 'GET',
    headers: (params) => buildBrexHeaders(params.apiKey),
  },

  transformResponse: async (response) => {
    const data = await parseBrexJson(response)
    return { success: true, output: mapBrexTrip(data) }
  },

  outputs: BREX_TRIP_OUTPUTS,
}
