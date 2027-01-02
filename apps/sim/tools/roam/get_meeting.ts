import { ErrorExtractorId } from '@/tools/error-extractors'
import {
  ROAM_MEETING_OUTPUT_PROPERTIES,
  type RoamGetMeetingParams,
  type RoamGetMeetingResponse,
} from '@/tools/roam/types'
import {
  mapMeeting,
  ROAM_ACCESS_TOKEN_PARAM,
  ROAM_API_BASE,
  roamHeaders,
  setQueryParam,
  toOptionalInteger,
} from '@/tools/roam/utils'
import type { ToolConfig } from '@/tools/types'

export const roamGetMeetingTool: ToolConfig<RoamGetMeetingParams, RoamGetMeetingResponse> = {
  id: 'roam_get_meeting',
  name: 'Roam Get Meeting',
  description:
    "Get a Roam meeting's details, including its AI-generated summary, action items, chapters, and participants.",
  version: '1.0.0',
  effect: 'read',
  oauth: { required: true, provider: 'roam', credentialKind: 'service-account' },
  errorExtractor: ErrorExtractorId.NESTED_ERROR_OBJECT,

  params: {
    ...ROAM_ACCESS_TOKEN_PARAM,
    meetingId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'The meeting ID (a UUID, as List Meetings or Search Meetings returns it)',
    },
    maxParticipants: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Maximum number of participants to include (default 10)',
    },
  },

  request: {
    url: (params) => {
      const url = new URL(`${ROAM_API_BASE}/meeting.info`)
      setQueryParam(url, 'id', params.meetingId)
      setQueryParam(
        url,
        'maxParticipants',
        toOptionalInteger(params.maxParticipants, 'Max participants')
      )
      return url.toString()
    },
    method: 'GET',
    headers: (params) => roamHeaders(params.accessToken),
  },

  transformResponse: async (response) => {
    return { success: true, output: { meeting: mapMeeting(await response.json()) } }
  },

  outputs: {
    meeting: {
      type: 'object',
      description: 'The meeting',
      properties: ROAM_MEETING_OUTPUT_PROPERTIES,
    },
  },
}
