import { toStringOrNull } from '@sim/utils/coerce'
import { toArray, toRecord } from '@sim/utils/object'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { RoamGetTranscriptParams, RoamGetTranscriptResponse } from '@/tools/roam/types'
import {
  mapTranscriptCue,
  ROAM_ACCESS_TOKEN_PARAM,
  ROAM_API_BASE,
  roamHeaders,
  setQueryParam,
} from '@/tools/roam/utils'
import type { ToolConfig } from '@/tools/types'

export const roamGetTranscriptTool: ToolConfig<RoamGetTranscriptParams, RoamGetTranscriptResponse> =
  {
    id: 'roam_get_transcript',
    name: 'Roam Get Meeting Transcript',
    description:
      "Get a Roam meeting's transcript as timed cues with speaker IDs, plus the spoken text joined in order.",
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
    },

    request: {
      url: (params) => {
        const url = new URL(`${ROAM_API_BASE}/meeting.transcript`)
        setQueryParam(url, 'id', params.meetingId)
        return url.toString()
      },
      method: 'GET',
      headers: (params) => roamHeaders(params.accessToken),
    },

    transformResponse: async (response) => {
      const data = toRecord(await response.json())
      const cues = toArray(data.cues).map(mapTranscriptCue)
      return {
        success: true,
        output: {
          meetingId: toStringOrNull(data.id) ?? '',
          cues,
          transcript: cues
            .map((cue) => cue.text)
            .filter(Boolean)
            .join('\n'),
        },
      }
    },

    outputs: {
      meetingId: { type: 'string', description: 'Meeting ID' },
      cues: {
        type: 'array',
        description: 'Transcript cues in chronological order',
        items: {
          type: 'object',
          properties: {
            speakerId: {
              type: 'string',
              description: 'Address ID of the speaker',
              nullable: true,
            },
            text: { type: 'string', description: 'Spoken text' },
            start: { type: 'number', description: 'Start, in milliseconds from the meeting start' },
            end: { type: 'number', description: 'End, in milliseconds from the meeting start' },
          },
        },
      },
      transcript: {
        type: 'string',
        description: 'The text of every cue, one per line, in order',
      },
    },
  }
