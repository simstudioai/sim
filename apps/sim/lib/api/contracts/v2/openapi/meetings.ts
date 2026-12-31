import {
  v2GetMeetingContract,
  v2ListMeetingsContract,
  v2ReadMeetingTranscriptContract,
} from '@/lib/api/contracts/v2/meetings'
import {
  documentedSchema,
  RATE_LIMIT_HEADERS,
  RESOURCE_ERRORS,
  WORKSPACE_API_KEY_DENIED,
} from '@/lib/api/contracts/v2/openapi/shared'
import { defineOpenApiRoute } from '@/lib/api/openapi/types'
import { meetingOperations } from '@/lib/meetings/application/operations'

const MEETING_LIST_ITEM_EXAMPLE = {
  id: '2d6b8e14-5c3a-4f97-a0d8-7b1e9c4f3a62',
  title: 'Launch planning',
  status: 'ready',
  startedAt: '2026-06-01T09:00:00.000Z',
  endedAt: '2026-06-01T09:45:00.000Z',
  owner: { id: 'user-123', name: 'Jane Smith' },
  gist: 'The team moved the launch to June 15 and agreed who writes the announcement.',
}

export const meetingOpenApiRoutes = [
  defineOpenApiRoute(
    v2ListMeetingsContract,
    {
      applicationOperation: meetingOperations.list,
      operationId: 'listMeetings',
      summary: 'List meetings',
      description: `List the meetings the caller owns and those other people shared with them, newest first by default. Organization Admins see no more than any other member. Deleted meetings are left out. ${WORKSPACE_API_KEY_DENIED}`,
      tags: ['Organizations'],
      errors: RESOURCE_ERRORS,
      success: { description: 'A page of meetings.', headers: RATE_LIMIT_HEADERS },
    },
    {
      params: documentedSchema(
        v2ListMeetingsContract.params,
        'ListMeetingsParams',
        'List meetings parameters',
        'Organization identifier.'
      ),
      query: documentedSchema(
        v2ListMeetingsContract.query,
        'ListMeetingsQuery',
        'List meetings query',
        'Whose meetings to list, sorting and pagination controls.'
      ),
      response: documentedSchema(
        v2ListMeetingsContract.response.schema,
        'ListMeetingsResponse',
        'List meetings response',
        'A page of meetings.',
        [{ data: [MEETING_LIST_ITEM_EXAMPLE], nextCursor: null }]
      ),
    }
  ),
  defineOpenApiRoute(
    v2GetMeetingContract,
    {
      applicationOperation: meetingOperations.get,
      operationId: 'getMeeting',
      summary: 'Get meeting',
      description: `Get a meeting the caller owns or that was shared with them, with its attendees and summary, and whether they can read its transcript. Any other meeting returns \`404\`. ${WORKSPACE_API_KEY_DENIED}`,
      tags: ['Organizations'],
      errors: RESOURCE_ERRORS,
      success: { description: 'The meeting.', headers: RATE_LIMIT_HEADERS },
    },
    {
      params: documentedSchema(
        v2GetMeetingContract.params,
        'GetMeetingParams',
        'Get meeting parameters',
        'Organization and meeting identifiers.'
      ),
      query: v2GetMeetingContract.query,
      response: documentedSchema(
        v2GetMeetingContract.response.schema,
        'GetMeetingResponse',
        'Get meeting response',
        'The meeting.',
        [
          {
            data: {
              ...MEETING_LIST_ITEM_EXAMPLE,
              timezone: 'America/Los_Angeles',
              attendees: [{ email: 'jane@example.com', name: 'Jane Smith' }],
              summary:
                '### Launch date\n\n- The launch moves to June 15.\n\n### Next steps\n\n- Jane: Write the announcement',
              notes: null,
              transcriptAvailable: true,
              transcriptUnavailableReason: null,
              transcriptEndsAtMs: null,
            },
          },
        ]
      ),
    }
  ),
  defineOpenApiRoute(
    v2ReadMeetingTranscriptContract,
    {
      applicationOperation: meetingOperations.readTranscript,
      operationId: 'readMeetingTranscript',
      summary: 'Read meeting transcript',
      description: `Read a meeting's transcript line by line, from the start. A transcript the caller cannot read returns \`403\`; Get meeting says why. While a meeting is being recorded, \`nextCursor\` is null at the newest line and later reads return more; speaker labels can still change, so read it again once the meeting has ended. ${WORKSPACE_API_KEY_DENIED}`,
      tags: ['Organizations'],
      errors: RESOURCE_ERRORS,
      success: { description: 'A page of transcript lines.', headers: RATE_LIMIT_HEADERS },
    },
    {
      params: documentedSchema(
        v2ReadMeetingTranscriptContract.params,
        'ReadMeetingTranscriptParams',
        'Read meeting transcript parameters',
        'Organization and meeting identifiers.'
      ),
      query: documentedSchema(
        v2ReadMeetingTranscriptContract.query,
        'ReadMeetingTranscriptQuery',
        'Read meeting transcript query',
        'Pagination controls.'
      ),
      response: documentedSchema(
        v2ReadMeetingTranscriptContract.response.schema,
        'ReadMeetingTranscriptResponse',
        'Read meeting transcript response',
        'A page of transcript lines.',
        [
          {
            data: [
              {
                lineNumber: 1,
                kind: 'speech',
                source: 'others',
                speakerLabel: 'Speaker 2',
                speakerName: 'Dana Kim',
                text: 'Can we move the launch to June 15?',
                startMs: 4200,
                endMs: 6900,
              },
            ],
            nextCursor: null,
          },
        ]
      ),
    }
  ),
] as const
