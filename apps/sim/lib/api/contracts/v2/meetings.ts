import { z } from 'zod'
import { noInputSchema } from '@/lib/api/contracts/primitives'
import { defineRouteContract } from '@/lib/api/contracts/types'
import { v2OrganizationParamsSchema } from '@/lib/api/contracts/v2/organizations'
import {
  v2CursorListResponse,
  v2DataResponse,
  v2PaginationFields,
  v2SortFields,
  v2TimestampSchema,
} from '@/lib/api/contracts/v2/shared'

const v2MeetingParamsSchema = v2OrganizationParamsSchema.extend({
  meetingId: z.uuid('meetingId must be a UUID').describe('Meeting identifier.'),
})

const v2MeetingListItemSchema = z
  .object({
    id: z.string().describe('Meeting identifier.'),
    title: z.string().describe('Meeting title.'),
    status: z
      .enum(['recording', 'paused', 'processing', 'ready', 'failed'])
      .describe(
        '`recording` or `paused` until the recording ends, `processing` while the summary is written, then `ready`, or `failed` when the summary could not be written. Resuming a recording returns the meeting to `recording`.'
      ),
    startedAt: v2TimestampSchema.describe('When the meeting started.'),
    endedAt: v2TimestampSchema
      .nullable()
      .describe('When the meeting ended, or null while it goes on or when that is not known.'),
    owner: z
      .object({
        id: z.string().describe('User identifier of the owner.'),
        name: z.string().describe('Display name of the owner.'),
      })
      .describe('Person who recorded or imported the meeting.'),
    gist: z
      .string()
      .nullable()
      .describe('The summary in one sentence, or null when there is no summary.'),
  })
  .meta({
    id: 'V2MeetingListItem',
    title: 'Meeting list item',
    description: 'A meeting the caller owns or was given access to.',
  })

const v2MeetingSchema = v2MeetingListItemSchema
  .extend({
    timezone: z.string().describe('IANA time zone the owner was in when the meeting started.'),
    attendees: z
      .array(
        z.object({
          email: z.string().describe('Email address of the attendee.'),
          name: z
            .string()
            .nullable()
            .describe('Name on the calendar event, or null when it has none.'),
        })
      )
      .describe(
        'People invited on the linked calendar event, at most 200; empty without one. An invitation does not mean the person attended or spoke.'
      ),
    summary: z
      .string()
      .nullable()
      .describe('Summary as Markdown, in the language of the meeting, or null when there is none.'),
    notes: z
      .string()
      .nullable()
      .describe('Private notes of the owner. Null for everyone else, and when there are none.'),
    transcriptAvailable: z
      .boolean()
      .describe(
        'Whether the caller can read the transcript. Lines are added while recording, and can be replaced shortly after it stops.'
      ),
    transcriptUnavailableReason: z
      .enum(['imported', 'sharing_off', 'retention'])
      .nullable()
      .describe(
        'Why the caller cannot read the transcript, or null when they can: `imported` when the meeting was imported without one, `sharing_off` when the organization does not share transcripts with people other than the owner, or `retention` when it passed the organization’s retention period.'
      ),
    transcriptEndsAtMs: z
      .number()
      .int()
      .nullable()
      .describe(
        'Where the transcript reached its size limit, in milliseconds from `startedAt`; nothing said after that is in it. Null when it did not, and when the caller cannot read it.'
      ),
  })
  .meta({
    id: 'V2Meeting',
    title: 'Meeting',
    description: 'A meeting with its attendees and summary.',
  })

const v2MeetingTranscriptLineSchema = z
  .object({
    lineNumber: z
      .number()
      .int()
      .describe(
        'Number of the line in this transcript. Numbers rise through the transcript and can skip. Links in the summary name a line by it. Where meetings are transcribed again after recording, the lines of a recording can be replaced and renumbered shortly after it stops.'
      ),
    kind: z
      .enum(['speech', 'gap'])
      .describe('`speech`, or `gap` where audio was lost; the text of a gap is empty.'),
    source: z
      .enum(['owner_microphone', 'others'])
      .describe(
        'Audio the line was heard in: `owner_microphone`, which can pick up more people than the owner, or `others` for the rest of the call.'
      ),
    speakerLabel: z
      .string()
      .nullable()
      .describe(
        'Voice told apart by speech recognition, such as `Speaker 2`, or null when none was. It does not name a person, and the same person can have several. Labels can be added or change during a recording and shortly after it, so read the transcript again once the meeting has ended.'
      ),
    speakerName: z
      .string()
      .nullable()
      .describe(
        "What the voice is called: the name the meeting's owner gave it, or else the display name Zoom, Google Meet or Microsoft Teams showed speaking while it spoke, or else one speech recognition inferred from what was said, such as an introduction. Null when none is known. It can change during a recording and after it."
      ),
    text: z.string().describe('What was heard.'),
    startMs: z.number().int().describe('Start of the line, in milliseconds from `startedAt`.'),
    endMs: z.number().int().describe('End of the line, in milliseconds from `startedAt`.'),
  })
  .meta({
    id: 'V2MeetingTranscriptLine',
    title: 'Meeting transcript line',
    description: 'One line of a meeting transcript.',
  })

/**
 * What a transcript cursor resumes after: the number of the last line read. Bounded, so that a
 * forged one cannot overflow the column.
 */
export const v2MeetingTranscriptCursorKeysSchema = z.tuple([z.number().int().min(0).max(1_000_000)])

export const v2ListMeetingsContract = defineRouteContract({
  method: 'GET',
  path: '/api/v2/organizations/[organizationId]/meetings',
  params: v2OrganizationParamsSchema,
  query: z
    .object({
      view: z
        .enum(['all', 'mine', 'shared'])
        .default('all')
        .describe(
          '`mine` for meetings the caller owns, `shared` for those other people shared with them, or `all` for both.'
        ),
      ...v2SortFields(['startedAt'] as const, { sortBy: 'startedAt', sortOrder: 'desc' }),
      ...v2PaginationFields({ description: 'Maximum meetings to return per page.' }),
    })
    .strict(),
  response: { mode: 'json', schema: v2CursorListResponse(v2MeetingListItemSchema) },
})

export const v2GetMeetingContract = defineRouteContract({
  method: 'GET',
  path: '/api/v2/organizations/[organizationId]/meetings/[meetingId]',
  params: v2MeetingParamsSchema,
  query: noInputSchema,
  response: { mode: 'json', schema: v2DataResponse(v2MeetingSchema) },
})

export const v2ReadMeetingTranscriptContract = defineRouteContract({
  method: 'GET',
  path: '/api/v2/organizations/[organizationId]/meetings/[meetingId]/transcript',
  params: v2MeetingParamsSchema,
  query: z
    .object(
      v2PaginationFields({
        max: 500,
        fallback: 100,
        description: 'Maximum transcript lines to return per page.',
      })
    )
    .strict(),
  response: { mode: 'json', schema: v2CursorListResponse(v2MeetingTranscriptLineSchema) },
})
