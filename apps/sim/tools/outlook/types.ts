import type { UserFile } from '@/executor/types'
import type { OutputProperty, ToolResponse } from '@/tools/types'

/**
 * Output property definitions for Microsoft Graph Outlook API responses.
 * @see https://learn.microsoft.com/en-us/graph/api/resources/message
 */

/**
 * Output definition for email address objects.
 * @see https://learn.microsoft.com/en-us/graph/api/resources/emailaddress
 */
export const OUTLOOK_EMAIL_ADDRESS_OUTPUT_PROPERTIES = {
  name: { type: 'string', description: 'Display name of the person or entity', optional: true },
  address: { type: 'string', description: 'Email address' },
} as const satisfies Record<string, OutputProperty>

/**
 * Output definition for message body objects.
 * @see https://learn.microsoft.com/en-us/graph/api/resources/itembody
 */
export const OUTLOOK_MESSAGE_BODY_OUTPUT_PROPERTIES = {
  contentType: { type: 'string', description: 'Body content type (text or html)', optional: true },
  content: { type: 'string', description: 'Body content', optional: true },
} as const satisfies Record<string, OutputProperty>

/**
 * Output definition for a Graph dateTimeTimeZone value on a message flag.
 * @see https://learn.microsoft.com/en-us/graph/api/resources/datetimetimezone
 */
const OUTLOOK_FLAG_DATETIME_OUTPUT_PROPERTIES = {
  dateTime: { type: 'string', description: 'Date and time (ISO 8601)', optional: true },
  timeZone: { type: 'string', description: 'Time zone name', optional: true },
} as const satisfies Record<string, OutputProperty>

/**
 * Output definition for a message follow-up flag.
 * @see https://learn.microsoft.com/en-us/graph/api/resources/followupflag
 */
const OUTLOOK_FLAG_OUTPUT_PROPERTIES = {
  flagStatus: {
    type: 'string',
    description: 'Flag status (notFlagged, flagged, complete)',
    optional: true,
  },
  startDateTime: {
    type: 'object',
    description: 'When the follow-up starts',
    optional: true,
    properties: OUTLOOK_FLAG_DATETIME_OUTPUT_PROPERTIES,
  },
  dueDateTime: {
    type: 'object',
    description: 'When the follow-up is due',
    optional: true,
    properties: OUTLOOK_FLAG_DATETIME_OUTPUT_PROPERTIES,
  },
  completedDateTime: {
    type: 'object',
    description: 'When the follow-up was completed',
    optional: true,
    properties: OUTLOOK_FLAG_DATETIME_OUTPUT_PROPERTIES,
  },
} as const satisfies Record<string, OutputProperty>

/**
 * Output definition for cleaned message objects returned by our tools.
 */
export const OUTLOOK_MESSAGE_OUTPUT_PROPERTIES = {
  id: { type: 'string', description: 'Unique message identifier' },
  subject: { type: 'string', description: 'Email subject', optional: true },
  bodyPreview: { type: 'string', description: 'Preview of the message body', optional: true },
  body: {
    type: 'object',
    description: 'Message body',
    optional: true,
    properties: OUTLOOK_MESSAGE_BODY_OUTPUT_PROPERTIES,
  },
  sender: {
    type: 'object',
    description: 'Sender information',
    optional: true,
    properties: OUTLOOK_EMAIL_ADDRESS_OUTPUT_PROPERTIES,
  },
  from: {
    type: 'object',
    description: 'From address information',
    optional: true,
    properties: OUTLOOK_EMAIL_ADDRESS_OUTPUT_PROPERTIES,
  },
  toRecipients: {
    type: 'array',
    description: 'To recipients',
    items: {
      type: 'object',
      properties: OUTLOOK_EMAIL_ADDRESS_OUTPUT_PROPERTIES,
    },
  },
  ccRecipients: {
    type: 'array',
    description: 'CC recipients',
    items: {
      type: 'object',
      properties: OUTLOOK_EMAIL_ADDRESS_OUTPUT_PROPERTIES,
    },
  },
  receivedDateTime: {
    type: 'string',
    description: 'When the message was received (ISO 8601)',
    optional: true,
  },
  sentDateTime: {
    type: 'string',
    description: 'When the message was sent (ISO 8601)',
    optional: true,
  },
  hasAttachments: {
    type: 'boolean',
    description: 'Whether the message has attachments',
    optional: true,
  },
  isRead: { type: 'boolean', description: 'Whether the message has been read', optional: true },
  importance: {
    type: 'string',
    description: 'Message importance (low, normal, high)',
    optional: true,
  },
  bccRecipients: {
    type: 'array',
    description: 'BCC recipients (only visible on messages you sent or drafted)',
    optional: true,
    items: {
      type: 'object',
      properties: OUTLOOK_EMAIL_ADDRESS_OUTPUT_PROPERTIES,
    },
  },
  replyTo: {
    type: 'array',
    description: 'Addresses replies should go to, when the sender set Reply-To',
    optional: true,
    items: {
      type: 'object',
      properties: OUTLOOK_EMAIL_ADDRESS_OUTPUT_PROPERTIES,
    },
  },
  internetMessageId: {
    type: 'string',
    description: 'RFC 2822 Message-ID header value',
    optional: true,
  },
  conversationId: {
    type: 'string',
    description: 'ID of the conversation (thread) the message belongs to',
    optional: true,
  },
  parentFolderId: {
    type: 'string',
    description: 'ID of the mail folder containing the message',
    optional: true,
  },
  categories: {
    type: 'array',
    description: 'Category names assigned to the message',
    optional: true,
    items: { type: 'string' },
  },
  flag: {
    type: 'object',
    description: 'Follow-up flag',
    optional: true,
    properties: OUTLOOK_FLAG_OUTPUT_PROPERTIES,
  },
  isDraft: { type: 'boolean', description: 'Whether the message is a draft', optional: true },
  webLink: {
    type: 'string',
    description: 'URL that opens the message in Outlook on the web',
    optional: true,
  },
} as const satisfies Record<string, OutputProperty>

/**
 * Output definition for attachment objects.
 * @see https://learn.microsoft.com/en-us/graph/api/resources/attachment
 */
export const OUTLOOK_ATTACHMENT_OUTPUT_PROPERTIES = {
  name: { type: 'string', description: 'Attachment filename' },
  contentType: { type: 'string', description: 'MIME type of the attachment' },
  size: { type: 'number', description: 'Attachment size in bytes' },
} as const satisfies Record<string, OutputProperty>

export interface OutlookSendParams {
  accessToken: string
  to: string
  subject: string
  body: string
  contentType?: 'text' | 'html'
  replyToMessageId?: string
  cc?: string
  bcc?: string
  replyTo?: string
  importance?: 'low' | 'normal' | 'high'
  attachments?: UserFile[]
}

export interface OutlookSendResponse extends ToolResponse {
  output: {
    message: string
    results: any
  }
}

export interface OutlookReadParams {
  accessToken: string
  folder: string
  maxResults: number
  messageId?: string
  includeAttachments?: boolean
  pageToken?: string
}

export interface OutlookReadResponse extends ToolResponse {
  output: {
    message: string
    results: CleanedOutlookMessage[]
    nextLink?: string | null
  }
}

export interface OutlookDraftParams {
  accessToken: string
  to: string
  cc?: string
  bcc?: string
  subject: string
  body: string
  contentType?: 'text' | 'html'
  replyTo?: string
  importance?: 'low' | 'normal' | 'high'
  attachments?: UserFile[]
}

export interface OutlookDraftResponse extends ToolResponse {
  output: {
    message: string
    results: any
  }
}

// Outlook API response interfaces
interface OutlookEmailAddress {
  name?: string
  address: string
}

export interface OutlookRecipient {
  emailAddress: OutlookEmailAddress
}

interface OutlookDateTimeTimeZone {
  dateTime?: string
  timeZone?: string
}

/** @see https://learn.microsoft.com/en-us/graph/api/resources/followupflag */
export interface OutlookFollowupFlag {
  flagStatus?: string
  startDateTime?: OutlookDateTimeTimeZone
  dueDateTime?: OutlookDateTimeTimeZone
  completedDateTime?: OutlookDateTimeTimeZone
}

export interface CleanedOutlookFlag {
  flagStatus: string | null
  startDateTime: OutlookDateTimeTimeZone | null
  dueDateTime: OutlookDateTimeTimeZone | null
  completedDateTime: OutlookDateTimeTimeZone | null
}

interface OutlookMessageBody {
  contentType?: string
  content?: string
}

export interface OutlookMessage {
  id: string
  subject?: string
  bodyPreview?: string
  body?: OutlookMessageBody
  sender?: OutlookRecipient
  from?: OutlookRecipient
  toRecipients?: OutlookRecipient[]
  ccRecipients?: OutlookRecipient[]
  bccRecipients?: OutlookRecipient[]
  receivedDateTime?: string
  sentDateTime?: string
  hasAttachments?: boolean
  isRead?: boolean
  importance?: string
  // Add other common fields
  '@odata.etag'?: string
  createdDateTime?: string
  lastModifiedDateTime?: string
  changeKey?: string
  categories?: string[]
  internetMessageId?: string
  parentFolderId?: string
  conversationId?: string
  conversationIndex?: string
  isDeliveryReceiptRequested?: boolean | null
  isReadReceiptRequested?: boolean
  isDraft?: boolean
  webLink?: string
  inferenceClassification?: string
  replyTo?: OutlookRecipient[]
  flag?: OutlookFollowupFlag
}

export interface OutlookMessagesResponse {
  '@odata.context'?: string
  '@odata.nextLink'?: string
  value: OutlookMessage[]
}

// Outlook attachment interface (for tool responses)
export interface OutlookAttachment {
  name: string
  data: Buffer | string
  contentType: string
  size: number
}

// Cleaned message interface for our response
export interface CleanedOutlookMessage {
  id: string
  subject?: string
  bodyPreview?: string
  body?: {
    contentType?: string
    content?: string
  }
  sender?: {
    name?: string
    address?: string
  }
  from?: {
    name?: string
    address?: string
  }
  toRecipients: Array<{
    name?: string
    address?: string
  }>
  ccRecipients: Array<{
    name?: string
    address?: string
  }>
  receivedDateTime?: string
  sentDateTime?: string
  hasAttachments?: boolean
  attachments?: OutlookAttachment[] | any[]
  isRead?: boolean
  importance?: string
  bccRecipients?: Array<{
    name?: string
    address?: string
  }>
  replyTo?: Array<{
    name?: string
    address?: string
  }>
  internetMessageId?: string | null
  conversationId?: string | null
  parentFolderId?: string | null
  categories?: string[]
  flag?: CleanedOutlookFlag | null
  isDraft?: boolean | null
  webLink?: string | null
}

export interface OutlookForwardParams {
  accessToken: string
  messageId: string
  to: string
  comment?: string
  cc?: string
  bcc?: string
}

export interface OutlookForwardResponse extends ToolResponse {
  output: {
    message: string
    results: any
  }
}

export interface OutlookMoveParams {
  accessToken: string
  messageId: string
  destinationId: string
}

export interface OutlookMoveResponse extends ToolResponse {
  output: {
    message: string
    results: {
      messageId: string
      newFolderId: string
    }
  }
}

export interface OutlookMarkReadParams {
  accessToken: string
  messageId: string
}

export interface OutlookMarkReadResponse extends ToolResponse {
  output: {
    message: string
    results: {
      messageId: string
      isRead: boolean
    }
  }
}

export interface OutlookDeleteParams {
  accessToken: string
  messageId: string
}

export interface OutlookDeleteResponse extends ToolResponse {
  output: {
    message: string
    results: {
      messageId: string
      status: string
    }
  }
}

export interface OutlookCopyParams {
  accessToken: string
  messageId: string
  destinationId: string
}

export interface OutlookCopyResponse extends ToolResponse {
  output: {
    message: string
    results: {
      originalMessageId: string
      copiedMessageId: string
      destinationFolderId: string
    }
  }
}

/**
 * Output definition for mail folder objects.
 * @see https://learn.microsoft.com/en-us/graph/api/resources/mailfolder
 */
export const OUTLOOK_FOLDER_OUTPUT_PROPERTIES = {
  id: { type: 'string', description: 'Unique folder identifier' },
  displayName: { type: 'string', description: 'Display name of the folder', optional: true },
  parentFolderId: {
    type: 'string',
    description: 'Identifier of the parent folder',
    optional: true,
  },
  childFolderCount: {
    type: 'number',
    description: 'Number of immediate child folders',
    optional: true,
  },
  unreadItemCount: {
    type: 'number',
    description: 'Number of unread items in the folder',
    optional: true,
  },
  totalItemCount: {
    type: 'number',
    description: 'Total number of items in the folder',
    optional: true,
  },
  isHidden: { type: 'boolean', description: 'Whether the folder is hidden', optional: true },
} as const satisfies Record<string, OutputProperty>

/**
 * Output definition for attachment metadata returned by list/get attachment tools.
 */
export const OUTLOOK_ATTACHMENT_METADATA_OUTPUT_PROPERTIES = {
  id: { type: 'string', description: 'Unique attachment identifier' },
  name: { type: 'string', description: 'Attachment filename', optional: true },
  contentType: { type: 'string', description: 'MIME type of the attachment', optional: true },
  size: { type: 'number', description: 'Attachment size in bytes', optional: true },
  isInline: {
    type: 'boolean',
    description: 'Whether the attachment is rendered inline in the message body',
    optional: true,
  },
  attachmentType: {
    type: 'string',
    description: 'Microsoft Graph attachment type (e.g. #microsoft.graph.fileAttachment)',
    optional: true,
  },
  lastModifiedDateTime: {
    type: 'string',
    description: 'When the attachment was last modified (ISO 8601)',
    optional: true,
  },
} as const satisfies Record<string, OutputProperty>

/** Cleaned mail folder returned by our tools. */
export interface CleanedOutlookFolder {
  id: string
  displayName?: string | null
  parentFolderId?: string | null
  childFolderCount?: number | null
  unreadItemCount?: number | null
  totalItemCount?: number | null
  isHidden?: boolean | null
}

/** Cleaned attachment metadata returned by our tools. */
export interface CleanedOutlookAttachmentMetadata {
  id: string
  name?: string | null
  contentType?: string | null
  size?: number | null
  isInline?: boolean | null
  attachmentType?: string | null
  lastModifiedDateTime?: string | null
}

export interface OutlookReplyParams {
  accessToken: string
  messageId: string
  comment?: string
  cc?: string
  bcc?: string
}

export interface OutlookReplyResponse extends ToolResponse {
  output: {
    message: string
    results: {
      status: string
      timestamp: string
      httpStatus?: number
      requestId?: string
    }
  }
}

export interface OutlookListFoldersParams {
  accessToken: string
  maxResults?: number
  includeHiddenFolders?: boolean
}

export interface OutlookListFoldersResponse extends ToolResponse {
  output: {
    message: string
    results: CleanedOutlookFolder[]
  }
}

export interface OutlookCreateFolderParams {
  accessToken: string
  displayName: string
  isHidden?: boolean
}

export interface OutlookCreateFolderResponse extends ToolResponse {
  output: {
    message: string
    results: CleanedOutlookFolder
  }
}

export interface OutlookListAttachmentsParams {
  accessToken: string
  messageId: string
}

export interface OutlookListAttachmentsResponse extends ToolResponse {
  output: {
    message: string
    results: CleanedOutlookAttachmentMetadata[]
  }
}

export interface OutlookGetAttachmentParams {
  accessToken: string
  messageId: string
  attachmentId: string
}

export interface OutlookGetAttachmentResponse extends ToolResponse {
  output: {
    message: string
    results: CleanedOutlookAttachmentMetadata
    attachments: UserFile[]
  }
}

export interface OutlookSearchParams {
  accessToken: string
  query: string
  maxResults?: number
  pageToken?: string
}

export interface OutlookSearchResponse extends ToolResponse {
  output: {
    message: string
    results: CleanedOutlookMessage[]
    nextLink?: string | null
  }
}

export interface OutlookUpdateMessageParams {
  accessToken: string
  messageId: string
  categories?: string[]
  flagStatus?: 'notFlagged' | 'flagged' | 'complete'
  importance?: 'low' | 'normal' | 'high'
}

export interface OutlookUpdateMessageResponse extends ToolResponse {
  output: {
    message: string
    results: {
      messageId: string
      subject?: string | null
      categories: string[]
      flagStatus?: string | null
      importance?: string | null
      isRead?: boolean | null
    }
  }
}

/**
 * Calendar output-property definitions for Microsoft Graph event responses.
 * @see https://learn.microsoft.com/en-us/graph/api/resources/event
 */

/**
 * Output definition for a Graph dateTimeTimeZone value.
 * @see https://learn.microsoft.com/en-us/graph/api/resources/datetimetimezone
 */
export const OUTLOOK_EVENT_DATETIME_OUTPUT_PROPERTIES = {
  dateTime: {
    type: 'string',
    description: 'Local date and time (ISO 8601, no offset)',
    optional: true,
  },
  timeZone: { type: 'string', description: 'IANA or Windows time zone name', optional: true },
} as const satisfies Record<string, OutputProperty>

/**
 * Output definition for a flattened event attendee.
 * @see https://learn.microsoft.com/en-us/graph/api/resources/attendee
 */
export const OUTLOOK_EVENT_ATTENDEE_OUTPUT_PROPERTIES = {
  name: { type: 'string', description: 'Attendee display name', optional: true },
  address: { type: 'string', description: 'Attendee email address', optional: true },
  type: {
    type: 'string',
    description: 'Attendee type (required, optional, or resource)',
    optional: true,
  },
  response: {
    type: 'string',
    description: 'Attendee response status (none, accepted, declined, tentativelyAccepted, ...)',
    optional: true,
  },
} as const satisfies Record<string, OutputProperty>

/** Output definition for the flattened online-meeting info. */
export const OUTLOOK_EVENT_ONLINE_MEETING_OUTPUT_PROPERTIES = {
  joinUrl: { type: 'string', description: 'URL to join the online meeting', optional: true },
} as const satisfies Record<string, OutputProperty>

/** Output definition for a cleaned calendar event returned by our tools. */
export const OUTLOOK_EVENT_OUTPUT_PROPERTIES = {
  id: { type: 'string', description: 'Unique event identifier' },
  subject: { type: 'string', description: 'Event subject/title', optional: true },
  bodyPreview: { type: 'string', description: 'Preview of the event body', optional: true },
  start: {
    type: 'object',
    description: 'Event start',
    optional: true,
    properties: OUTLOOK_EVENT_DATETIME_OUTPUT_PROPERTIES,
  },
  end: {
    type: 'object',
    description: 'Event end',
    optional: true,
    properties: OUTLOOK_EVENT_DATETIME_OUTPUT_PROPERTIES,
  },
  isAllDay: {
    type: 'boolean',
    description: 'Whether the event lasts the entire day',
    optional: true,
  },
  location: { type: 'string', description: 'Event location display name', optional: true },
  organizer: {
    type: 'object',
    description: 'Event organizer',
    optional: true,
    properties: OUTLOOK_EMAIL_ADDRESS_OUTPUT_PROPERTIES,
  },
  attendees: {
    type: 'array',
    description: 'Event attendees',
    items: {
      type: 'object',
      properties: OUTLOOK_EVENT_ATTENDEE_OUTPUT_PROPERTIES,
    },
  },
  onlineMeeting: {
    type: 'object',
    description: 'Online-meeting join details, if any',
    optional: true,
    properties: OUTLOOK_EVENT_ONLINE_MEETING_OUTPUT_PROPERTIES,
  },
  webLink: {
    type: 'string',
    description: 'URL that opens the event in Outlook on the web',
    optional: true,
  },
} as const satisfies Record<string, OutputProperty>

/** Cleaned dateTimeTimeZone value returned by our tools. */
interface CleanedOutlookEventDateTime {
  dateTime?: string
  timeZone?: string
}

/** Cleaned event attendee returned by our tools. */
export interface CleanedOutlookEventAttendee {
  name?: string
  address?: string
  type?: string
  response?: string
}

/** Cleaned calendar event returned by our tools. */
export interface CleanedOutlookEvent {
  id: string
  subject?: string
  bodyPreview?: string
  start?: CleanedOutlookEventDateTime
  end?: CleanedOutlookEventDateTime
  isAllDay?: boolean
  location?: string
  organizer?: {
    name?: string
    address?: string
  }
  attendees: CleanedOutlookEventAttendee[]
  onlineMeeting?: {
    joinUrl?: string
  } | null
  webLink?: string
}

/** Raw Microsoft Graph dateTimeTimeZone value. */
export interface GraphDateTimeTimeZone {
  dateTime: string
  timeZone?: string
}

/** Raw Microsoft Graph emailAddress value. */
interface GraphEmailAddress {
  name?: string
  address?: string
}

/** Raw Microsoft Graph attendee value. */
export interface GraphAttendee {
  type?: string
  status?: {
    response?: string
    time?: string
  }
  emailAddress?: GraphEmailAddress
}

/** Raw Microsoft Graph event resource (subset of fields we consume). */
export interface GraphEvent {
  id: string
  subject?: string
  bodyPreview?: string
  body?: {
    contentType?: string
    content?: string
  }
  start?: GraphDateTimeTimeZone
  end?: GraphDateTimeTimeZone
  isAllDay?: boolean
  isOnlineMeeting?: boolean
  onlineMeeting?: {
    joinUrl?: string
  } | null
  webLink?: string
  location?: {
    displayName?: string
  }
  organizer?: {
    emailAddress?: GraphEmailAddress
  }
  attendees?: GraphAttendee[]
  '@odata.etag'?: string
}

/** Raw Microsoft Graph list response for events / calendarView. */
export interface GraphEventsResponse {
  '@odata.context'?: string
  '@odata.nextLink'?: string
  value: GraphEvent[]
}

export interface OutlookCalendarListEventsParams {
  accessToken: string
  /** Calendar to read. Omit for the mailbox's default calendar. */
  calendarId?: string
  /** Required unless `pageToken` is supplied, which already encodes the window. */
  startDateTime?: string
  /** Required unless `pageToken` is supplied, which already encodes the window. */
  endDateTime?: string
  maxResults?: number
  orderBy?: string
  /** Full `@odata.nextLink` URL from a previous page. */
  pageToken?: string
}

export interface OutlookCalendarListEventsResponse extends ToolResponse {
  output: {
    message: string
    results: CleanedOutlookEvent[]
    nextLink?: string
  }
}

export interface OutlookCalendarGetEventParams {
  accessToken: string
  eventId: string
}

export interface OutlookCalendarGetEventResponse extends ToolResponse {
  output: {
    message: string
    results: CleanedOutlookEvent
  }
}

export interface OutlookCalendarCreateEventParams {
  accessToken: string
  /** Calendar to create the event in. Omit for the mailbox's default calendar. */
  calendarId?: string
  subject: string
  startDateTime: string
  endDateTime: string
  timeZone?: string
  body?: string
  contentType?: 'text' | 'html'
  location?: string
  attendees?: string | string[]
  isAllDay?: boolean
  isOnlineMeeting?: boolean
}

export interface OutlookCalendarCreateEventResponse extends ToolResponse {
  output: {
    message: string
    results: CleanedOutlookEvent
  }
}

export interface OutlookCalendarUpdateEventParams {
  accessToken: string
  eventId: string
  subject?: string
  startDateTime?: string
  endDateTime?: string
  timeZone?: string
  body?: string
  contentType?: 'text' | 'html'
  location?: string
  attendees?: string | string[]
  isAllDay?: boolean
  isOnlineMeeting?: boolean
}

export interface OutlookCalendarUpdateEventResponse extends ToolResponse {
  output: {
    message: string
    results: CleanedOutlookEvent
  }
}

export interface OutlookCalendarDeleteEventParams {
  accessToken: string
  eventId: string
}

export interface OutlookCalendarDeleteEventResponse extends ToolResponse {
  output: {
    message: string
    results: {
      eventId: string
      status: string
    }
  }
}

export type OutlookCalendarResponseType = 'accept' | 'tentativelyAccept' | 'decline'

export interface OutlookCalendarRespondParams {
  accessToken: string
  eventId: string
  responseType: OutlookCalendarResponseType
  comment?: string
  sendResponse?: boolean
}

export interface OutlookCalendarRespondResponse extends ToolResponse {
  output: {
    message: string
    results: {
      eventId: string
      responseType: OutlookCalendarResponseType
      status: string
      httpStatus?: number
      requestId?: string
    }
  }
}

/** Params shared by tools that take only the Outlook access token. */
export interface OutlookAccessTokenParams {
  accessToken: string
}

/** Response shape of the mailbox-settings, rule, category, contact, and calendar list tools. */
export interface OutlookResultsResponse<TResults> extends ToolResponse {
  output: {
    message: string
    results: TResults
    nextLink?: string | null
  }
}

export const OUTLOOK_AUTO_REPLY_STATUSES = ['disabled', 'alwaysEnabled', 'scheduled'] as const
export const OUTLOOK_AUTO_REPLY_AUDIENCES = ['none', 'contactsOnly', 'all'] as const
type OutlookAutoReplyStatus = (typeof OUTLOOK_AUTO_REPLY_STATUSES)[number]
type OutlookAutoReplyAudience = (typeof OUTLOOK_AUTO_REPLY_AUDIENCES)[number]

/** @see https://learn.microsoft.com/en-us/graph/api/resources/automaticrepliessetting */
export interface CleanedOutlookAutoReplies {
  status: string | null
  externalAudience: string | null
  internalReplyMessage: string | null
  externalReplyMessage: string | null
  scheduledStartDateTime: GraphDateTimeTimeZone | null
  scheduledEndDateTime: GraphDateTimeTimeZone | null
}

export interface OutlookSetAutoRepliesParams {
  accessToken: string
  status: OutlookAutoReplyStatus
  externalAudience?: OutlookAutoReplyAudience
  internalReplyMessage?: string
  externalReplyMessage?: string
  scheduledStartDateTime?: string
  scheduledEndDateTime?: string
  timeZone?: string
}

/** @see https://learn.microsoft.com/en-us/graph/api/resources/messagerule */
export interface CleanedOutlookRule {
  id: string
  displayName: string | null
  sequence: number | null
  isEnabled: boolean | null
  hasError: boolean | null
  isReadOnly: boolean | null
  conditions: Record<string, unknown> | null
  actions: Record<string, unknown> | null
  exceptions: Record<string, unknown> | null
}

export interface OutlookRuleWriteParams {
  accessToken: string
  ruleId?: string
  displayName?: string
  sequence?: number
  isEnabled?: boolean
  conditions?: Record<string, unknown> | string
  actions?: Record<string, unknown> | string
  exceptions?: Record<string, unknown> | string
}

export interface OutlookDeleteRuleParams {
  accessToken: string
  ruleId: string
}

/** @see https://learn.microsoft.com/en-us/graph/api/resources/outlookcategory */
export interface CleanedOutlookCategory {
  id: string
  displayName: string | null
  color: string | null
}

export interface OutlookCreateCategoryParams {
  accessToken: string
  displayName: string
  color?: string
}

/** @see https://learn.microsoft.com/en-us/graph/api/resources/contact */
export interface CleanedOutlookContact {
  id: string
  displayName: string | null
  givenName: string | null
  surname: string | null
  emailAddresses: Array<{ address: string | null; name: string | null }>
  businessPhones: string[]
  mobilePhone: string | null
  companyName: string | null
  jobTitle: string | null
}

export interface OutlookListContactsParams {
  accessToken: string
  maxResults?: number
  pageToken?: string
}

export interface OutlookCreateContactParams {
  accessToken: string
  givenName?: string
  surname?: string
  emailAddresses?: string
  businessPhones?: string
  mobilePhone?: string
  companyName?: string
  jobTitle?: string
}

export interface OutlookSendDraftParams {
  accessToken: string
  messageId: string
}

export interface OutlookCreateReplyDraftParams {
  accessToken: string
  messageId: string
  replyAll?: boolean
  comment?: string
}

/** @see https://learn.microsoft.com/en-us/graph/api/resources/calendar */
export interface CleanedOutlookCalendar {
  id: string
  name: string | null
  color: string | null
  isDefaultCalendar: boolean | null
  canEdit: boolean | null
  owner: { name: string | null; address: string | null } | null
}

export const OUTLOOK_AUTO_REPLIES_OUTPUT_PROPERTIES = {
  status: {
    type: 'string',
    description: 'disabled, alwaysEnabled, or scheduled',
    optional: true,
    nullable: true,
  },
  externalAudience: {
    type: 'string',
    description: 'External senders who get the reply: none, contactsOnly, or all',
    optional: true,
    nullable: true,
  },
  internalReplyMessage: {
    type: 'string',
    description: 'Reply sent to people inside the organization',
    optional: true,
    nullable: true,
  },
  externalReplyMessage: {
    type: 'string',
    description: 'Reply sent to people outside the organization',
    optional: true,
    nullable: true,
  },
  scheduledStartDateTime: {
    type: 'json',
    description: 'Start of the scheduled window: {dateTime, timeZone}',
    optional: true,
    nullable: true,
  },
  scheduledEndDateTime: {
    type: 'json',
    description: 'End of the scheduled window: {dateTime, timeZone}',
    optional: true,
    nullable: true,
  },
} as const satisfies Record<string, OutputProperty>

export const OUTLOOK_RULE_OUTPUT_PROPERTIES = {
  id: { type: 'string', description: 'Rule ID' },
  displayName: { type: 'string', description: 'Rule name', optional: true, nullable: true },
  sequence: {
    type: 'number',
    description: 'Order the rule runs in',
    optional: true,
    nullable: true,
  },
  isEnabled: {
    type: 'boolean',
    description: 'Whether the rule is enabled',
    optional: true,
    nullable: true,
  },
  hasError: {
    type: 'boolean',
    description: 'Whether the rule is in an error state',
    optional: true,
    nullable: true,
  },
  isReadOnly: {
    type: 'boolean',
    description: 'Whether the rule cannot be changed through the API',
    optional: true,
    nullable: true,
  },
  conditions: {
    type: 'json',
    description: 'Conditions that trigger the rule',
    optional: true,
    nullable: true,
  },
  actions: { type: 'json', description: 'Actions the rule takes', optional: true, nullable: true },
  exceptions: {
    type: 'json',
    description: 'Conditions that exempt a message',
    optional: true,
    nullable: true,
  },
} as const satisfies Record<string, OutputProperty>

export const OUTLOOK_CATEGORY_OUTPUT_PROPERTIES = {
  id: { type: 'string', description: 'Category ID' },
  displayName: { type: 'string', description: 'Category name', optional: true, nullable: true },
  color: {
    type: 'string',
    description: 'Color preset (preset0–preset24) or none',
    optional: true,
    nullable: true,
  },
} as const satisfies Record<string, OutputProperty>

export const OUTLOOK_CONTACT_OUTPUT_PROPERTIES = {
  id: { type: 'string', description: 'Contact ID' },
  displayName: { type: 'string', description: 'Display name', optional: true, nullable: true },
  givenName: { type: 'string', description: 'First name', optional: true, nullable: true },
  surname: { type: 'string', description: 'Last name', optional: true, nullable: true },
  emailAddresses: {
    type: 'json',
    description: 'Email addresses: [{address, name}]',
    optional: true,
    nullable: true,
  },
  businessPhones: {
    type: 'json',
    description: 'Business phone numbers',
    optional: true,
    nullable: true,
  },
  mobilePhone: {
    type: 'string',
    description: 'Mobile phone number',
    optional: true,
    nullable: true,
  },
  companyName: { type: 'string', description: 'Company name', optional: true, nullable: true },
  jobTitle: { type: 'string', description: 'Job title', optional: true, nullable: true },
} as const satisfies Record<string, OutputProperty>

export const OUTLOOK_CALENDAR_OUTPUT_PROPERTIES = {
  id: { type: 'string', description: 'Calendar ID' },
  name: { type: 'string', description: 'Calendar name', optional: true, nullable: true },
  color: { type: 'string', description: 'Calendar color theme', optional: true, nullable: true },
  isDefaultCalendar: {
    type: 'boolean',
    description: "Whether this is the user's default calendar",
    optional: true,
    nullable: true,
  },
  canEdit: {
    type: 'boolean',
    description: 'Whether the user can write to it',
    optional: true,
    nullable: true,
  },
  owner: {
    type: 'json',
    description: 'Calendar owner: {name, address}',
    optional: true,
    nullable: true,
  },
} as const satisfies Record<string, OutputProperty>
