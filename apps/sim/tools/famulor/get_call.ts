import { toStringOrNull } from '@sim/utils/coerce'
import { toArray, toRecord } from '@sim/utils/object'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { FamulorGetCallParams, FamulorGetCallResponse } from '@/tools/famulor/types'
import {
  FAMULOR_AUTH_PARAMS,
  FAMULOR_CALL_OUTPUT_PROPERTIES,
  FAMULOR_OAUTH,
  FAMULOR_READ_RETRY,
  famulorHeaders,
  famulorUrl,
  mapFamulorCall,
} from '@/tools/famulor/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const famulorGetCallTool: ToolConfig<FamulorGetCallParams, FamulorGetCallResponse> = {
  id: 'famulor_get_call',
  name: 'Famulor Get Call',
  description:
    'Get one Famulor call with its transcript, AI summary, recording URL, contact, and event log.',
  version: '1.0.0',
  effect: 'read',
  oauth: FAMULOR_OAUTH,
  errorExtractor: ErrorExtractorId.NESTED_ERROR_OBJECT,

  params: {
    ...FAMULOR_AUTH_PARAMS,
    callId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'ID of the call',
    },
  },

  request: {
    url: (params) => famulorUrl(params, `/calls/${safeUrlPathSegment(params.callId, 'callId')}`),
    method: 'GET',
    headers: (params) => famulorHeaders(params.accessToken),
    retry: FAMULOR_READ_RETRY,
  },

  transformResponse: async (response) => {
    const c = toRecord(toRecord(await response.json()).data)
    return {
      success: true,
      output: {
        call: {
          ...mapFamulorCall(c),
          structuredTranscript: toStringOrNull(c.structured_transcript),
          transcript: c.transcript ?? null,
          recordingUrl: toStringOrNull(c.recording_url),
          events: toArray(c.events),
          contact: c.contact ? toRecord(c.contact) : null,
        },
      },
    }
  },

  outputs: {
    call: {
      type: 'object',
      description: 'The call with its transcript and details',
      properties: {
        ...FAMULOR_CALL_OUTPUT_PROPERTIES,
        structuredTranscript: {
          type: 'string',
          description: 'Transcript as one line per turn, formatted as "ai: …" / "human: …"',
          nullable: true,
        },
        transcript: {
          type: 'json',
          description: 'Transcript object {items, order_version} in conversation order',
          nullable: true,
        },
        recordingUrl: {
          type: 'string',
          description: 'Signed recording URL, valid for 1 hour',
          nullable: true,
        },
        events: {
          type: 'array',
          description: 'Call events in chronological order',
          items: { type: 'json' },
        },
        contact: {
          type: 'json',
          description: 'Linked contact {id, name, email, phone, call_count, campaign_id}',
          nullable: true,
        },
      },
    },
  },
}
