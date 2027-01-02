import { toStringOrNull } from '@sim/utils/coerce'
import { toRecord } from '@sim/utils/object'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { RoamCreateMeetingLinkParams, RoamCreateMeetingLinkResponse } from '@/tools/roam/types'
import {
  meetingLinkBody,
  ROAM_ACCESS_TOKEN_PARAM,
  ROAM_API_BASE,
  roamHeaders,
} from '@/tools/roam/utils'
import type { ToolConfig } from '@/tools/types'

/** The params `meeting.link.create` and `meeting.link.update` share. */
export const ROAM_MEETING_LINK_PARAMS = {
  name: {
    type: 'string',
    required: true,
    visibility: 'user-or-llm',
    description: 'Meeting name',
  },
  host: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description:
      "Host email, a member of your Roam. With a personal access token it defaults to the token owner and must match the owner's email if given.",
  },
  start: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Meeting start time (RFC 3339)',
  },
  end: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Meeting end time (RFC 3339)',
  },
  requireUnconfirmedEmail: {
    type: 'boolean',
    required: false,
    visibility: 'user-or-llm',
    description: 'Whether guests must verify they own their email address before joining',
  },
} as const satisfies ToolConfig['params']

export const roamCreateMeetingLinkTool: ToolConfig<
  RoamCreateMeetingLinkParams,
  RoamCreateMeetingLinkResponse
> = {
  id: 'roam_create_meeting_link',
  name: 'Roam Create Meeting Link',
  description: 'Create a Roam meeting link that guests can use to join a meeting.',
  version: '1.0.0',
  effect: 'write',
  oauth: { required: true, provider: 'roam', credentialKind: 'service-account' },
  errorExtractor: ErrorExtractorId.NESTED_ERROR_OBJECT,

  params: {
    ...ROAM_ACCESS_TOKEN_PARAM,
    ...ROAM_MEETING_LINK_PARAMS,
  },

  request: {
    url: `${ROAM_API_BASE}/meeting.link.create`,
    method: 'POST',
    headers: (params) => roamHeaders(params.accessToken),
    body: (params) => meetingLinkBody(params),
  },

  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: {
        meetingLinkId: toStringOrNull(data.id),
        url: toStringOrNull(data.url),
      },
    }
  },

  outputs: {
    meetingLinkId: { type: 'string', description: 'Meeting link ID', optional: true },
    url: { type: 'string', description: 'Meeting link URL', optional: true },
  },
}
