import { toArray, toRecord } from '@sim/utils/object'
import { UserFailure } from '@/lib/core/errors/user-failure'
import type {
  TaplioAnalyticsPost,
  TaplioComment,
  TaplioCommentDraft,
  TaplioConnection,
  TaplioDraft,
  TaplioEngagementComment,
  TaplioEngagementPost,
  TaplioInspiration,
  TaplioLike,
  TaplioMedia,
  TaplioPost,
} from '@/tools/taplio/types'
import type { ToolConfig } from '@/tools/types'

const TAPLIO_API_BASE = 'https://api.taplio.com/v1'

/** Identifies calls made from Sim in Taplio's API usage reporting. */
const TAPLIO_SOURCE = 'sim'

export const taplioAuthParams = {
  accessToken: {
    type: 'string',
    required: true,
    visibility: 'hidden',
    description: 'Taplio API key resolved from the selected credential',
  },
} as const satisfies ToolConfig['params']

export const taplioOAuth = {
  required: true,
  provider: 'taplio',
  credentialKind: 'service-account',
} as const

/** Optional page size and cursor shared by every list operation. */
export const taplioPageParams = {
  limit: {
    type: 'number',
    required: false,
    visibility: 'user-or-llm',
    description: 'Maximum number of results to return (1 to 50, default 20)',
  },
  cursor: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Cursor from a previous call (nextCursor) to get the next page',
  },
} as const satisfies ToolConfig['params']

export const TAPLIO_NEXT_CURSOR_OUTPUT = {
  type: 'string',
  description: 'Cursor for the next page, or null when there are no more results',
  nullable: true,
} as const

/**
 * Auth headers, plus a JSON content type for requests that send a body. An Agent tool with no
 * credential selected reaches here with no key.
 */
export function taplioHeaders(
  accessToken: string | undefined,
  hasBody = false
): Record<string, string> {
  if (!accessToken) {
    throw new UserFailure('Select a Taplio credential to run this tool')
  }
  return {
    Authorization: `Bearer ${accessToken}`,
    Accept: 'application/json',
    'X-Taplio-Source': TAPLIO_SOURCE,
    ...(hasBody ? { 'Content-Type': 'application/json' } : {}),
  }
}

/**
 * Builds an absolute Taplio API URL. Empty query values are skipped: the API rejects an empty
 * optional parameter with a validation error instead of ignoring it.
 */
export function buildTaplioUrl(
  path: string,
  query: Record<string, string | number | null | undefined> = {}
): string {
  const url = new URL(`${TAPLIO_API_BASE}${path}`)
  for (const [name, value] of Object.entries(query)) {
    if (value === undefined || value === null) continue
    const text = typeof value === 'string' ? value.trim() : String(value)
    if (text === '') continue
    url.searchParams.set(name, text)
  }
  return url.toString()
}

/** Trims a required text param and rejects an empty value before the request is sent. */
export function requiredText(value: unknown, label: string): string {
  const text = typeof value === 'string' ? value.trim() : value == null ? '' : String(value)
  if (!text) throw new UserFailure(`${label} is required`)
  return text
}

/** Every Taplio response wraps its payload as `{ data, meta }`. */
export async function readTaplioData(response: Response): Promise<{
  data: unknown
  nextCursor: string | null
}> {
  const body = toRecord(await response.json())
  const nextCursor = toRecord(body.meta).next_cursor
  return {
    data: body.data,
    nextCursor: typeof nextCursor === 'string' && nextCursor ? nextCursor : null,
  }
}

function str(value: unknown): string | null {
  return typeof value === 'string' ? value : null
}

function num(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function strings(value: unknown): string[] {
  return toArray(value).filter((item): item is string => typeof item === 'string')
}

function mapMedia(payload: unknown): TaplioMedia {
  const data = toRecord(payload)
  return {
    id: str(data.id),
    type: str(data.type),
    url: str(data.url),
    title: str(data.title),
  }
}

export function mapTaplioDraft(payload: unknown): TaplioDraft {
  const data = toRecord(payload)
  return {
    id: str(data.id),
    status: str(data.status),
    content: str(data.content),
    media: toArray(data.media).map(mapMedia),
    createdAt: str(data.created_at),
    updatedAt: str(data.updated_at),
  }
}

export function mapTaplioPost(payload: unknown): TaplioPost {
  const data = toRecord(payload)
  return {
    id: str(data.id),
    status: str(data.status),
    content: str(data.content),
    url: str(data.url),
    mediaType: str(data.media_type),
    media: toArray(data.media).map(mapMedia),
    createdAt: str(data.created_at),
    scheduledFor: str(data.scheduled_for),
    sentAt: str(data.sent_at),
  }
}

export function mapTaplioAnalyticsPost(payload: unknown): TaplioAnalyticsPost {
  const data = toRecord(payload)
  return {
    id: str(data.id),
    content: str(data.content),
    createdAt: str(data.created_at),
    mediaType: str(data.media_type),
    mediaUrls: strings(data.raw_media_urls),
    tags: strings(data.tags),
    impressions: num(data.impressions),
    likes: num(data.likes),
    comments: num(data.comments),
    shares: num(data.shares),
  }
}

export function mapTaplioCommentDraft(payload: unknown): TaplioCommentDraft {
  const data = toRecord(payload)
  return {
    id: str(data.id),
    status: str(data.status),
    postUrn: str(data.post_urn),
    replyToCommentId: str(data.comment_id),
    commentUrn: str(data.comment_urn),
    content: str(data.content),
    scheduledFor: str(data.scheduled_for),
    failureReason: str(data.failure_reason),
    createdAt: str(data.created_at),
    updatedAt: str(data.updated_at),
  }
}

export function mapTaplioComment(payload: unknown): TaplioComment {
  const data = toRecord(payload)
  const stats = toRecord(data.stats)
  return {
    commentUrn: str(data.comment_urn),
    postUrn: str(data.post_urn),
    content: str(data.content),
    postedAt: str(data.posted_at),
    impressions: num(stats.impressions_count),
    likes: num(stats.like_count),
    replies: num(stats.reply_count),
  }
}

export function mapTaplioLike(payload: unknown): TaplioLike {
  const data = toRecord(payload)
  return {
    postUrn: str(data.post_urn),
    url: str(data.url),
    status: str(data.status),
    scheduledFor: str(data.scheduled_for),
    failureReason: str(data.failure_reason),
    createdAt: str(data.created_at),
  }
}

export function mapTaplioConnection(payload: unknown): TaplioConnection {
  const data = toRecord(payload)
  return {
    username: str(data.username),
    status: str(data.status),
    scheduledFor: str(data.scheduled_for),
    skippedReason: str(data.skipped_reason),
    failureReason: str(data.failure_reason),
    createdAt: str(data.created_at),
  }
}

export function mapTaplioEngagementPost(payload: unknown): TaplioEngagementPost {
  const data = toRecord(payload)
  const author = toRecord(data.author)
  const metrics = toRecord(data.metrics)
  return {
    postUrn: str(data.post_urn),
    url: str(data.url),
    text: str(data.text),
    contentType: str(data.content_type),
    postedAt: str(data.posted_at),
    authorName: str(author.name),
    authorHeadline: str(author.headline),
    authorProfileUrl: str(author.profile_url),
    authorFollowers: num(author.followers_count),
    likes: num(metrics.likes),
    comments: num(metrics.comments),
    shares: num(metrics.shares),
  }
}

export function mapTaplioEngagementComment(payload: unknown): TaplioEngagementComment {
  const data = toRecord(payload)
  const commenter = toRecord(data.commenter)
  return {
    commentUrn: str(data.comment_urn),
    postUrn: str(data.post_urn),
    text: str(data.text),
    postedAt: str(data.posted_at),
    replyCount: num(data.reply_count),
    pinned: typeof data.pinned === 'boolean' ? data.pinned : null,
    commenterName: str(commenter.name),
    commenterHeadline: str(commenter.headline),
    commenterProfileUrl: str(commenter.linkedin_url),
  }
}

export function mapTaplioInspiration(payload: unknown): TaplioInspiration {
  const data = toRecord(payload)
  const author = toRecord(data.author)
  const metrics = toRecord(data.metrics)
  return {
    url: str(data.url),
    content: str(data.content),
    language: str(data.language),
    publishedAt: str(data.published_at),
    authorName: str(author.name),
    authorHeadline: str(author.headline),
    authorProfileUrl: str(author.profile_url),
    authorFollowers: num(author.followers_count),
    likes: num(metrics.likes),
    comments: num(metrics.comments),
    shares: num(metrics.shares),
  }
}
