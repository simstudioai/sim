import { toStringOrNull } from '@sim/utils/coerce'
import { toArray, toRecord, toRecordOrNull } from '@sim/utils/object'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { RoamSearchMeetingsParams, RoamSearchMeetingsResponse } from '@/tools/roam/types'
import {
  ROAM_ACCESS_TOKEN_PARAM,
  ROAM_API_BASE,
  roamHeaders,
  setQueryParam,
} from '@/tools/roam/utils'
import type { ToolConfig } from '@/tools/types'

const stringsOf = (value: unknown): string[] =>
  toArray(value).filter((entry): entry is string => typeof entry === 'string')

export const roamSearchMeetingsTool: ToolConfig<
  RoamSearchMeetingsParams,
  RoamSearchMeetingsResponse
> = {
  id: 'roam_search_meetings',
  name: 'Roam Search Meetings',
  description:
    "Search the transcripts and summaries of the token owner's Roam meetings with AI-powered search, returning matching meetings with highlighted excerpts.",
  version: '1.0.0',
  effect: 'read',
  oauth: { required: true, provider: 'roam', credentialKind: 'service-account' },
  errorExtractor: ErrorExtractorId.NESTED_ERROR_OBJECT,

  params: {
    ...ROAM_ACCESS_TOKEN_PARAM,
    query: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Keywords or a natural-language question to search meetings for',
    },
    after: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only return meetings after this date (YYYY-MM-DD)',
    },
    before: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only return meetings before this date (YYYY-MM-DD)',
    },
    timezone: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'IANA timezone the dates are read in (e.g. America/New_York)',
    },
  },

  request: {
    url: (params) => {
      const url = new URL(`${ROAM_API_BASE}/meeting.search`)
      setQueryParam(url, 'query', params.query)
      setQueryParam(url, 'after', params.after)
      setQueryParam(url, 'before', params.before)
      setQueryParam(url, 'timezone', params.timezone)
      return url.toString()
    },
    method: 'GET',
    headers: (params) => roamHeaders(params.accessToken),
  },

  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    const filter = toRecordOrNull(data.inferredFilter)
    return {
      success: true,
      output: {
        results: toArray(data.results).map((value) => {
          const result = toRecord(value)
          return {
            meetingId: toStringOrNull(result.meetingId),
            meetingName: toStringOrNull(result.meetingName),
            meetingDate: toStringOrNull(result.meetingDate),
            participants: stringsOf(result.participants),
            highlightedSummary: toStringOrNull(result.highlightedSummary),
            highlightedTranscript: toStringOrNull(result.highlightedTranscript),
          }
        }),
        inferredQuery: toStringOrNull(data.inferredQuery),
        inferredFilter: filter
          ? {
              after: toStringOrNull(filter.after),
              before: toStringOrNull(filter.before),
              attendees: stringsOf(filter.attendees),
            }
          : null,
      },
    }
  },

  outputs: {
    results: {
      type: 'array',
      description: 'Meetings matching the search',
      items: {
        type: 'object',
        properties: {
          meetingId: { type: 'string', description: 'Meeting ID', nullable: true },
          meetingName: { type: 'string', description: 'Meeting title', nullable: true },
          meetingDate: { type: 'string', description: 'Meeting date (RFC 3339)', nullable: true },
          participants: {
            type: 'array',
            description: 'Participant names',
            items: { type: 'string' },
          },
          highlightedSummary: {
            type: 'string',
            description: 'Relevant summary excerpt, with matches in **bold**',
            nullable: true,
          },
          highlightedTranscript: {
            type: 'string',
            description: 'Relevant transcript excerpt, with matches in **bold**',
            nullable: true,
          },
        },
      },
    },
    inferredQuery: {
      type: 'string',
      description: 'The search query as Roam refined it',
      optional: true,
    },
    inferredFilter: {
      type: 'object',
      description: 'Filters Roam inferred from the query',
      optional: true,
      properties: {
        after: { type: 'string', description: 'Inferred start date (YYYY-MM-DD)', nullable: true },
        before: { type: 'string', description: 'Inferred end date (YYYY-MM-DD)', nullable: true },
        attendees: {
          type: 'array',
          description: 'Inferred attendee filter',
          items: { type: 'string' },
        },
      },
    },
  },
}
