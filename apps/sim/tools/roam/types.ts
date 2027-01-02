import type { OutputProperty, ToolResponse } from '@/tools/types'

/** A meeting participant or host, as Roam's `MeetingParticipant` schema documents it. */
export interface RoamParticipant {
  type: string
  id: string
  name: string
  email: string | null
}

/** An AI-extracted action item from a meeting (`MeetingActionItem`). */
export interface RoamActionItem {
  id: string | null
  title: string
  description: string | null
  complete: boolean
  assigneeId: string | null
  suggestedAssigneeId: string | null
  suggestedAssigneeName: string | null
  assignedToMe: boolean | null
  suggestedForMe: boolean | null
}

/** A meeting chapter. `start` is milliseconds since the meeting's start. */
export interface RoamChapter {
  name: string | null
  start: number | null
  synopsis: string | null
}

/** A meeting as `meeting.list` returns it. */
export interface RoamMeetingListItem {
  id: string
  title: string
  subtitle: string | null
  start: string
  participantCount: number
  hasVideo: boolean
  videoStatus: string
  host: RoamParticipant | null
  summary: string | null
  actionItems: RoamActionItem[]
  chapters: RoamChapter[]
}

/** A meeting as `meeting.info` returns it. */
export interface RoamMeeting extends RoamMeetingListItem {
  end: string | null
  participants: RoamParticipant[]
  participantsOmitted: boolean
}

interface RoamMeetingSearchResult {
  meetingId: string | null
  meetingName: string | null
  meetingDate: string | null
  participants: string[]
  highlightedSummary: string | null
  highlightedTranscript: string | null
}

interface RoamInferredFilter {
  after: string | null
  before: string | null
  attendees: string[]
}

export interface RoamTranscriptCue {
  speakerId: string | null
  text: string
  start: number
  end: number
}

export interface RoamChatItem {
  id: string
  type: string
  mime: string | null
  name: string
  url: string
  thumbnail: string | null
  size: number | null
  width: number | null
  height: number | null
  created: string
}

interface RoamChatVoice {
  audioUrl: string
  duration: number
  transcript: string | null
}

interface RoamChatPoll {
  question: string | null
  options: { id: string | null; text: string | null }[]
  allowMultipleAnswers: boolean | null
  closesAt: string | null
}

interface RoamChatSender {
  name: string | null
  imageUrl: string | null
}

/** A chat message as `chat.history` and `chat.search` return it (`ChatMessage`). */
export interface RoamChatMessage {
  userId: string
  userType: string
  chatId: string | null
  timestamp: number
  threadTimestamp: number | null
  replyTimestamp: number | null
  text: string | null
  contentType: string
  replyCount: number
  mentions: string[]
  items: RoamChatItem[]
  voice: RoamChatVoice | null
  poll: RoamChatPoll | null
  sender: RoamChatSender | null
}

export interface RoamCalendarEvent {
  id: string
  title: string
  description: string | null
  start: string
  end: string
  allDay: boolean | null
  attendees: { name: string | null; email: string | null; status: string | null }[]
  meetingLink: { id: string | null; url: string | null } | null
}

/** Every Roam tool reads its bearer token from the saved Roam credential. */
interface RoamAuthParams {
  accessToken: string
}

/** Roam takes exactly one of these as the chat a message is read from or sent to. */
export interface RoamChatDestinationParams {
  chatId?: string
  groupId?: string
  userIds?: string | string[]
}

export interface RoamSearchMeetingsParams extends RoamAuthParams {
  query: string
  after?: string
  before?: string
  timezone?: string
}

export interface RoamSearchMeetingsResponse extends ToolResponse {
  output: {
    results: RoamMeetingSearchResult[]
    inferredQuery: string | null
    inferredFilter: RoamInferredFilter | null
  }
}

export interface RoamListMeetingsParams extends RoamAuthParams {
  after?: string
  before?: string
  limit?: number | string
  cursor?: string
  expand?: string | string[]
}

export interface RoamListMeetingsResponse extends ToolResponse {
  output: {
    meetings: RoamMeetingListItem[]
    nextCursor: string | null
  }
}

export interface RoamGetMeetingParams extends RoamAuthParams {
  meetingId: string
  maxParticipants?: number | string
}

export interface RoamGetMeetingResponse extends ToolResponse {
  output: {
    meeting: RoamMeeting
  }
}

export interface RoamGetTranscriptParams extends RoamAuthParams {
  meetingId: string
}

export interface RoamGetTranscriptResponse extends ToolResponse {
  output: {
    meetingId: string
    cues: RoamTranscriptCue[]
    transcript: string
  }
}

export interface RoamSearchChatParams extends RoamAuthParams {
  query?: string
  groupNames?: string | string[]
  fromEmails?: string | string[]
  withEmails?: string | string[]
  after?: string
  before?: string
  chatTypes?: string | string[]
  sort?: string
  limit?: number | string
  cursor?: string
}

export interface RoamSearchChatResponse extends ToolResponse {
  output: {
    messages: RoamChatMessage[]
    nextCursor: string | null
  }
}

export interface RoamGetChatHistoryParams extends RoamAuthParams, RoamChatDestinationParams {
  threadTimestamp?: number | string
  after?: string
  before?: string
  ascending?: boolean | string
  limit?: number | string
  cursor?: string
}

export interface RoamGetChatHistoryResponse extends ToolResponse {
  output: {
    chatId: string
    messages: RoamChatMessage[]
    nextCursor: string | null
    threadTimestamp: number | null
  }
}

export interface RoamSendMessageParams extends RoamAuthParams, RoamChatDestinationParams {
  text: string
  threadTimestamp?: number | string
  sendAt?: string
}

export interface RoamSendMessageResponse extends ToolResponse {
  output: {
    chatId: string | null
    timestamp: number | null
    threadTimestamp: number | null
    scheduledMessageId: string | null
    sendAt: string | null
  }
}

export interface RoamCreateCalendarEventParams extends RoamAuthParams {
  title: string
  start: string
  end: string
  description?: string
  attendees?: string | string[]
  timeZone?: string
  allDay?: boolean | string
  rrule?: string
  host?: string
}

export interface RoamCreateCalendarEventResponse extends ToolResponse {
  output: {
    event: RoamCalendarEvent
  }
}

export interface RoamCreateMeetingLinkParams extends RoamAuthParams {
  name: string
  host?: string
  start?: string
  end?: string
  requireUnconfirmedEmail?: boolean | string
}

export interface RoamCreateMeetingLinkResponse extends ToolResponse {
  output: {
    meetingLinkId: string | null
    url: string | null
  }
}

export interface RoamUpdateMeetingLinkParams extends RoamCreateMeetingLinkParams {
  meetingLinkId: string
}

export interface RoamUpdateMeetingLinkResponse extends ToolResponse {
  output: {
    meetingLinkId: string
    updated: boolean
  }
}

const ROAM_PARTICIPANT_OUTPUT_PROPERTIES = {
  type: { type: 'string', description: 'Whether the participant is a workspace member or a guest' },
  id: { type: 'string', description: "The participant's address ID" },
  name: { type: 'string', description: 'Display name of the participant' },
  email: {
    type: 'string',
    description: 'Email address (needs the user:read.email scope)',
    nullable: true,
  },
} as const satisfies Record<string, OutputProperty>

const ROAM_ACTION_ITEM_OUTPUT_PROPERTIES = {
  id: { type: 'string', description: 'Action item ID', nullable: true },
  title: { type: 'string', description: 'Action item title' },
  description: { type: 'string', description: 'Longer description', nullable: true },
  complete: { type: 'boolean', description: 'Whether the action item is marked complete' },
  assigneeId: {
    type: 'string',
    description: 'User ID the item was explicitly assigned to',
    nullable: true,
  },
  suggestedAssigneeId: {
    type: 'string',
    description: 'AI-suggested assignee user ID',
    nullable: true,
  },
  suggestedAssigneeName: {
    type: 'string',
    description: 'Display name of the assignee, or of the AI-suggested assignee',
    nullable: true,
  },
  assignedToMe: {
    type: 'boolean',
    description: 'Whether the item is assigned to the token owner',
    nullable: true,
  },
  suggestedForMe: {
    type: 'boolean',
    description: 'Whether the item is AI-suggested for the token owner',
    nullable: true,
  },
} as const satisfies Record<string, OutputProperty>

const ROAM_CHAPTER_OUTPUT_PROPERTIES = {
  name: { type: 'string', description: 'Chapter name', nullable: true },
  start: {
    type: 'number',
    description: "Chapter start, in milliseconds after the meeting's start",
    nullable: true,
  },
  synopsis: { type: 'string', description: 'Brief synopsis of the chapter', nullable: true },
} as const satisfies Record<string, OutputProperty>

export const ROAM_MEETING_LIST_ITEM_OUTPUT_PROPERTIES = {
  id: { type: 'string', description: 'Meeting ID' },
  title: { type: 'string', description: 'Meeting title' },
  subtitle: { type: 'string', description: 'Meeting subtitle', nullable: true },
  start: { type: 'string', description: 'Meeting start time (RFC 3339)' },
  participantCount: { type: 'number', description: 'Total number of participants' },
  hasVideo: { type: 'boolean', description: 'Whether the meeting was video recorded' },
  videoStatus: {
    type: 'string',
    description: 'Video recording status: none, processing, or available',
  },
  host: {
    type: 'object',
    description: 'The meeting host',
    nullable: true,
    properties: ROAM_PARTICIPANT_OUTPUT_PROPERTIES,
  },
  summary: {
    type: 'string',
    description: 'AI-generated meeting summary, when requested or available',
    nullable: true,
  },
  actionItems: {
    type: 'array',
    description: 'AI-extracted action items, when requested or available',
    items: { type: 'object', properties: ROAM_ACTION_ITEM_OUTPUT_PROPERTIES },
  },
  chapters: {
    type: 'array',
    description: 'Meeting chapters, when requested or available',
    items: { type: 'object', properties: ROAM_CHAPTER_OUTPUT_PROPERTIES },
  },
} as const satisfies Record<string, OutputProperty>

export const ROAM_MEETING_OUTPUT_PROPERTIES = {
  ...ROAM_MEETING_LIST_ITEM_OUTPUT_PROPERTIES,
  end: {
    type: 'string',
    description: 'Meeting end time (RFC 3339); null while the meeting is in progress',
    nullable: true,
  },
  participants: {
    type: 'array',
    description: 'Resolved participants, up to the requested maximum (needs the user:read scope)',
    items: { type: 'object', properties: ROAM_PARTICIPANT_OUTPUT_PROPERTIES },
  },
  participantsOmitted: {
    type: 'boolean',
    description: 'Whether there are more participants than were resolved',
  },
} as const satisfies Record<string, OutputProperty>

export const ROAM_CHAT_MESSAGE_OUTPUT_PROPERTIES = {
  userId: { type: 'string', description: 'Principal ID of the sender' },
  userType: { type: 'string', description: 'Sender type: user or bot' },
  chatId: { type: 'string', description: 'ID of the chat the message belongs to', nullable: true },
  timestamp: { type: 'number', description: 'Message key, in Unix microseconds' },
  threadTimestamp: {
    type: 'number',
    description: 'Timestamp of the thread parent, for thread replies',
    nullable: true,
  },
  replyTimestamp: {
    type: 'number',
    description: 'Timestamp of the message this one quotes',
    nullable: true,
  },
  text: {
    type: 'string',
    description: 'Message text as GitHub-flavored markdown, with <@ID> mention tokens',
    nullable: true,
  },
  contentType: { type: 'string', description: 'Content type: text, voice, block, or poll' },
  replyCount: { type: 'number', description: "Number of replies in the message's thread" },
  mentions: {
    type: 'array',
    description: 'IDs referenced by mention tokens in the text, plus "all" for a broadcast',
    items: { type: 'string' },
  },
  items: {
    type: 'array',
    description: 'Files attached to the message',
    items: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Item ID' },
        type: { type: 'string', description: 'Item type: photo or blob' },
        mime: { type: 'string', description: 'MIME type', nullable: true },
        name: { type: 'string', description: 'File name' },
        url: { type: 'string', description: 'URL of the uploaded item' },
        thumbnail: { type: 'string', description: 'Thumbnail URL (photos only)', nullable: true },
        size: { type: 'number', description: 'Size in bytes', nullable: true },
        width: { type: 'number', description: 'Width in pixels (images only)', nullable: true },
        height: { type: 'number', description: 'Height in pixels (images only)', nullable: true },
        created: { type: 'string', description: 'When the item was created' },
      },
    },
  },
  voice: {
    type: 'object',
    description: 'Voice note, when contentType is voice',
    nullable: true,
    properties: {
      audioUrl: { type: 'string', description: 'URL of the voice-note audio (m4a)' },
      duration: { type: 'number', description: 'Duration in milliseconds' },
      transcript: { type: 'string', description: 'Transcript of the voice note', nullable: true },
    },
  },
  poll: {
    type: 'object',
    description: 'Poll, when contentType is poll',
    nullable: true,
    properties: {
      question: { type: 'string', description: 'Poll question', nullable: true },
      options: {
        type: 'array',
        description: 'Poll answer options',
        items: {
          type: 'object',
          properties: {
            id: { type: 'string', description: 'Option ID', nullable: true },
            text: { type: 'string', description: 'Option text', nullable: true },
          },
        },
      },
      allowMultipleAnswers: {
        type: 'boolean',
        description: 'Whether voters can pick several options',
        nullable: true,
      },
      closesAt: { type: 'string', description: 'When the poll closes', nullable: true },
    },
  },
  sender: {
    type: 'object',
    description: 'Per-message sender display override, when the message carries one',
    nullable: true,
    properties: {
      name: { type: 'string', description: 'Display name override', nullable: true },
      imageUrl: { type: 'string', description: 'Avatar URL override', nullable: true },
    },
  },
} as const satisfies Record<string, OutputProperty>

export const ROAM_CALENDAR_EVENT_OUTPUT_PROPERTIES = {
  id: { type: 'string', description: 'Calendar event ID (provider-specific)' },
  title: { type: 'string', description: 'Event title' },
  description: { type: 'string', description: 'Event description', nullable: true },
  start: { type: 'string', description: 'Event start time' },
  end: { type: 'string', description: 'Event end time' },
  allDay: { type: 'boolean', description: 'Whether this is an all-day event', nullable: true },
  attendees: {
    type: 'array',
    description: 'Attendees as stored on the calendar event',
    items: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Attendee name', nullable: true },
        email: { type: 'string', description: 'Attendee email', nullable: true },
        status: { type: 'string', description: 'RSVP status, if provided', nullable: true },
      },
    },
  },
  meetingLink: {
    type: 'object',
    description: 'The Roam meeting link attached to the event',
    nullable: true,
    properties: {
      id: { type: 'string', description: 'Meeting link ID', nullable: true },
      url: { type: 'string', description: 'Meeting link URL', nullable: true },
    },
  },
} as const satisfies Record<string, OutputProperty>
