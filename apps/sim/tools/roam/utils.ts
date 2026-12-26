import {
  toBooleanFromInput,
  toBooleanOrNull,
  toNumberOrNull,
  toStringOrNull,
} from '@sim/utils/coerce'
import { toArray, toRecord, toRecordOrNull } from '@sim/utils/object'
import type {
  RoamActionItem,
  RoamCalendarEvent,
  RoamChapter,
  RoamChatDestinationParams,
  RoamChatItem,
  RoamChatMessage,
  RoamCreateMeetingLinkParams,
  RoamMeeting,
  RoamMeetingListItem,
  RoamParticipant,
  RoamTranscriptCue,
} from '@/tools/roam/types'
import type { ToolConfig } from '@/tools/types'

/** Hidden bearer token the executor fills from the saved Roam credential. */
export const ROAM_ACCESS_TOKEN_PARAM = {
  accessToken: {
    type: 'string',
    required: true,
    visibility: 'hidden',
    description: 'Roam personal access token resolved from the saved Roam credential',
  },
} as const satisfies ToolConfig['params']

/**
 * Base URL for the Roam API (v1).
 * @see https://developer.ro.am/chat-v1.json
 */
export const ROAM_API_BASE = 'https://api.ro.am/v1'

/**
 * Roam shapes each response by the dated version its token was created on unless the request
 * names one, so an older token would read older shapes than the ones these tools map.
 * @see https://developer.ro.am/docs/guides/api-versioning
 */
const ROAM_API_VERSION = '2026-08-25'

/** Roam authenticates every request with a bearer token (a personal access token, `rmp-…`). */
export function roamHeaders(accessToken: string): Record<string, string> {
  return {
    Authorization: `Bearer ${accessToken}`,
    Accept: 'application/json',
    'Content-Type': 'application/json',
    'Roam-Version': ROAM_API_VERSION,
  }
}

/**
 * Reads a list that may arrive as an array, a JSON array string, or comma-separated text from a
 * block field or an agent. Blank entries are dropped.
 */
export function toStringList(value: unknown): string[] {
  let entries: unknown[]
  if (Array.isArray(value)) {
    entries = value
  } else if (typeof value === 'string') {
    const trimmed = value.trim()
    if (!trimmed) return []
    let parsed: unknown
    if (trimmed.startsWith('[')) {
      try {
        parsed = JSON.parse(trimmed)
      } catch {
        parsed = undefined
      }
    }
    entries = Array.isArray(parsed) ? parsed : trimmed.split(',')
  } else {
    return []
  }
  return entries.map((entry) => String(entry).trim()).filter(Boolean)
}

/** Sets a query parameter only when the value was given. */
export function setQueryParam(url: URL, name: string, value: unknown): void {
  if (value === undefined || value === null) return
  const text = String(value).trim()
  if (text) url.searchParams.set(name, text)
}

/** An optional whole number from a block field or an agent; blank is `undefined`. */
export function toOptionalInteger(value: unknown, label: string): number | undefined {
  if (value === undefined || value === null || value === '') return undefined
  const parsed = typeof value === 'number' ? value : Number(String(value).trim())
  if (!Number.isInteger(parsed)) throw new Error(`${label} must be a whole number`)
  return parsed
}

/** Roam answers 400 when a request names more than one chat, so exactly one must be given. */
export function roamChatDestination(
  params: RoamChatDestinationParams
): { chatId: string } | { groupId: string } | { userIds: string[] } {
  const chatId = params.chatId?.trim()
  const groupId = params.groupId?.trim()
  const userIds = toStringList(params.userIds)
  const given = [chatId, groupId, userIds.length > 0 ? userIds : undefined].filter(Boolean)
  if (given.length !== 1) {
    throw new Error('Provide exactly one of Chat ID, Group ID, or User IDs.')
  }
  if (chatId) return { chatId }
  if (groupId) return { groupId }
  return { userIds }
}

/** The fields `meeting.link.create` and `meeting.link.update` share, sending only those given. */
export function meetingLinkBody(params: RoamCreateMeetingLinkParams): Record<string, unknown> {
  const body: Record<string, unknown> = { name: params.name.trim() }
  const host = params.host?.trim()
  if (host) body.host = host
  const start = params.start?.trim()
  if (start) body.start = start
  const end = params.end?.trim()
  if (end) body.end = end
  const requireUnconfirmedEmail = toBooleanFromInput(params.requireUnconfirmedEmail)
  if (requireUnconfirmedEmail !== undefined) body.requireUnconfirmedEmail = requireUnconfirmedEmail
  return body
}

function mapParticipant(value: unknown): RoamParticipant | null {
  const raw = toRecordOrNull(value)
  if (!raw) return null
  return {
    type: toStringOrNull(raw.type) ?? '',
    id: toStringOrNull(raw.id) ?? '',
    name: toStringOrNull(raw.name) ?? '',
    email: toStringOrNull(raw.email),
  }
}

function mapParticipants(value: unknown): RoamParticipant[] {
  return toArray(value)
    .map(mapParticipant)
    .filter((participant): participant is RoamParticipant => participant !== null)
}

function mapActionItem(value: unknown): RoamActionItem {
  const raw = toRecord(value)
  return {
    id: toStringOrNull(raw.id),
    title: toStringOrNull(raw.title) ?? '',
    description: toStringOrNull(raw.description),
    complete: raw.complete === true,
    assigneeId: toStringOrNull(raw.assigneeId),
    suggestedAssigneeId: toStringOrNull(raw.suggestedAssigneeId),
    suggestedAssigneeName: toStringOrNull(raw.suggestedAssigneeName),
    assignedToMe: toBooleanOrNull(raw.assignedToMe),
    suggestedForMe: toBooleanOrNull(raw.suggestedForMe),
  }
}

function mapChapter(value: unknown): RoamChapter {
  const raw = toRecord(value)
  return {
    name: toStringOrNull(raw.name),
    start: toNumberOrNull(raw.start),
    synopsis: toStringOrNull(raw.synopsis),
  }
}

export function mapMeetingListItem(value: unknown): RoamMeetingListItem {
  const raw = toRecord(value)
  return {
    id: toStringOrNull(raw.id) ?? '',
    title: toStringOrNull(raw.title) ?? '',
    subtitle: toStringOrNull(raw.subtitle),
    start: toStringOrNull(raw.start) ?? '',
    participantCount: toNumberOrNull(raw.participantCount) ?? 0,
    hasVideo: raw.hasVideo === true,
    videoStatus: toStringOrNull(raw.videoStatus) ?? '',
    host: mapParticipant(raw.host),
    summary: toStringOrNull(raw.summary),
    actionItems: toArray(raw.actionItems).map(mapActionItem),
    chapters: toArray(raw.chapters).map(mapChapter),
  }
}

export function mapMeeting(value: unknown): RoamMeeting {
  const raw = toRecord(value)
  return {
    ...mapMeetingListItem(raw),
    end: toStringOrNull(raw.end),
    participants: mapParticipants(raw.participants),
    participantsOmitted: raw.participantsOmitted === true,
  }
}

export function mapTranscriptCue(value: unknown): RoamTranscriptCue {
  const raw = toRecord(value)
  return {
    speakerId: toStringOrNull(raw.speakerId),
    text: toStringOrNull(raw.text) ?? '',
    start: toNumberOrNull(raw.start) ?? 0,
    end: toNumberOrNull(raw.end) ?? 0,
  }
}

function mapChatItem(value: unknown): RoamChatItem {
  const raw = toRecord(value)
  return {
    id: toStringOrNull(raw.id) ?? '',
    type: toStringOrNull(raw.type) ?? '',
    mime: toStringOrNull(raw.mime),
    name: toStringOrNull(raw.name) ?? '',
    url: toStringOrNull(raw.url) ?? '',
    thumbnail: toStringOrNull(raw.thumbnail),
    size: toNumberOrNull(raw.size),
    width: toNumberOrNull(raw.width),
    height: toNumberOrNull(raw.height),
    created: toStringOrNull(raw.created) ?? '',
  }
}

export function mapChatMessage(value: unknown): RoamChatMessage {
  const raw = toRecord(value)
  const voice = toRecordOrNull(raw.voice)
  const poll = toRecordOrNull(raw.poll)
  const sender = toRecordOrNull(raw.sender)
  return {
    userId: toStringOrNull(raw.userId) ?? '',
    userType: toStringOrNull(raw.userType) ?? '',
    chatId: toStringOrNull(raw.chatId),
    timestamp: toNumberOrNull(raw.timestamp) ?? 0,
    threadTimestamp: toNumberOrNull(raw.threadTimestamp),
    replyTimestamp: toNumberOrNull(raw.replyTimestamp),
    text: toStringOrNull(raw.text),
    contentType: toStringOrNull(raw.contentType) ?? '',
    replyCount: toNumberOrNull(raw.replyCount) ?? 0,
    mentions: toArray(raw.mentions).filter((id): id is string => typeof id === 'string'),
    items: toArray(raw.items).map(mapChatItem),
    voice: voice
      ? {
          audioUrl: toStringOrNull(voice.audioUrl) ?? '',
          duration: toNumberOrNull(voice.duration) ?? 0,
          transcript: toStringOrNull(voice.transcript),
        }
      : null,
    poll: poll
      ? {
          question: toStringOrNull(poll.question),
          options: toArray(poll.options).map((option) => {
            const entry = toRecord(option)
            return { id: toStringOrNull(entry.id), text: toStringOrNull(entry.text) }
          }),
          allowMultipleAnswers: toBooleanOrNull(poll.allowMultipleAnswers),
          closesAt: toStringOrNull(poll.closesAt),
        }
      : null,
    sender: sender
      ? { name: toStringOrNull(sender.name), imageUrl: toStringOrNull(sender.imageUrl) }
      : null,
  }
}

export function mapCalendarEvent(value: unknown): RoamCalendarEvent {
  const raw = toRecord(value)
  const meetingLink = toRecordOrNull(raw.meetingLink)
  return {
    id: toStringOrNull(raw.id) ?? '',
    title: toStringOrNull(raw.title) ?? '',
    description: toStringOrNull(raw.description),
    start: toStringOrNull(raw.start) ?? '',
    end: toStringOrNull(raw.end) ?? '',
    allDay: toBooleanOrNull(raw.allDay),
    attendees: toArray(raw.attendees).map((attendee) => {
      const entry = toRecord(attendee)
      return {
        name: toStringOrNull(entry.name),
        email: toStringOrNull(entry.email),
        status: toStringOrNull(entry.status),
      }
    }),
    meetingLink: meetingLink
      ? { id: toStringOrNull(meetingLink.id), url: toStringOrNull(meetingLink.url) }
      : null,
  }
}
