import { ErrorExtractorId } from '@/tools/error-extractors'
import { ROAM_MEETING_LINK_PARAMS } from '@/tools/roam/create_meeting_link'
import type { RoamUpdateMeetingLinkParams, RoamUpdateMeetingLinkResponse } from '@/tools/roam/types'
import {
  meetingLinkBody,
  ROAM_ACCESS_TOKEN_PARAM,
  ROAM_API_BASE,
  roamHeaders,
} from '@/tools/roam/utils'
import type { ToolConfig } from '@/tools/types'

export const roamUpdateMeetingLinkTool: ToolConfig<
  RoamUpdateMeetingLinkParams,
  RoamUpdateMeetingLinkResponse
> = {
  id: 'roam_update_meeting_link',
  name: 'Roam Update Meeting Link',
  description:
    'Update the name, times, or guest email verification of a Roam meeting link the token owner hosts. The host cannot change, and Roam needs the name on every update.',
  version: '1.0.0',
  effect: 'write',
  oauth: { required: true, provider: 'roam', credentialKind: 'service-account' },
  errorExtractor: ErrorExtractorId.NESTED_ERROR_OBJECT,

  params: {
    ...ROAM_ACCESS_TOKEN_PARAM,
    meetingLinkId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'The meeting link ID',
    },
    ...ROAM_MEETING_LINK_PARAMS,
    host: {
      ...ROAM_MEETING_LINK_PARAMS.host,
      description:
        'Host email. The host cannot change, so if given it must match the current host.',
    },
  },

  request: {
    url: `${ROAM_API_BASE}/meeting.link.update`,
    method: 'POST',
    headers: (params) => roamHeaders(params.accessToken),
    body: (params) => ({ id: params.meetingLinkId.trim(), ...meetingLinkBody(params) }),
  },

  // Roam answers a successful update with 204 and no body.
  transformResponse: async (_response, params) => ({
    success: true,
    output: { meetingLinkId: params?.meetingLinkId.trim() ?? '', updated: true },
  }),

  outputs: {
    meetingLinkId: { type: 'string', description: 'ID of the updated meeting link' },
    updated: { type: 'boolean', description: 'Whether Roam accepted the update' },
  },
}
