import type { ToolOutputProperty, ToolResponse } from '@/tools/types'

interface TaplioAuthParams {
  accessToken: string
}

interface TaplioPageParams {
  limit?: number
  cursor?: string
}

export type TaplioListCuratedFeedsParams = TaplioAuthParams

export interface TaplioDraftIdParams extends TaplioAuthParams {
  draftId: string
}

export interface TaplioPostDraftContentParams extends TaplioAuthParams {
  content: string
}

export interface TaplioUpdatePostDraftParams extends TaplioDraftIdParams {
  content: string
}

export interface TaplioAttachMediaParams extends TaplioDraftIdParams {
  mediaUrl: string
  documentTitle?: string
}

export interface TaplioSchedulePostParams extends TaplioDraftIdParams {
  scheduledFor: string
}

export interface TaplioPostIdParams extends TaplioAuthParams {
  postId: string
}

export interface TaplioListPostDraftsParams extends TaplioAuthParams, TaplioPageParams {}

export interface TaplioListPostsParams extends TaplioAuthParams, TaplioPageParams {
  status?: string
  from?: string
  to?: string
}

export interface TaplioDateRangeParams extends TaplioAuthParams {
  from?: string
  to?: string
}

export interface TaplioPostAnalyticsParams extends TaplioDateRangeParams, TaplioPageParams {}

export interface TaplioSearchInspirationParams extends TaplioAuthParams, TaplioPageParams {
  query: string
  language?: string
  author?: string
  minLikes?: number
  minComments?: number
  maxDaysOld?: number
}

export interface TaplioFindPostsToCommentParams extends TaplioAuthParams, TaplioPageParams {
  source?: string
  feed?: string
}

export interface TaplioFindCommentsToReplyParams extends TaplioAuthParams, TaplioPageParams {
  postIds: string
}

export interface TaplioCreateCommentDraftParams extends TaplioAuthParams {
  postUrn: string
  content: string
  replyToCommentId?: string
}

export interface TaplioCommentDraftIdParams extends TaplioAuthParams {
  commentDraftId: string
}

export interface TaplioUpdateCommentDraftParams extends TaplioCommentDraftIdParams {
  content: string
}

export interface TaplioListCommentDraftsParams extends TaplioAuthParams, TaplioPageParams {
  status?: string
}

export interface TaplioListCommentsParams extends TaplioAuthParams, TaplioPageParams {
  postUrn?: string
}

export interface TaplioPostUrnParams extends TaplioAuthParams {
  postUrn: string
}

export interface TaplioUsernameParams extends TaplioAuthParams {
  username: string
}

export interface TaplioListConnectionRequestsParams extends TaplioAuthParams, TaplioPageParams {}

export interface TaplioMedia {
  id: string | null
  type: string | null
  url: string | null
  title: string | null
}

export interface TaplioDraft {
  id: string | null
  status: string | null
  content: string | null
  media: TaplioMedia[]
  createdAt: string | null
  updatedAt: string | null
}

export interface TaplioPost {
  id: string | null
  status: string | null
  content: string | null
  url: string | null
  mediaType: string | null
  media: TaplioMedia[]
  createdAt: string | null
  scheduledFor: string | null
  sentAt: string | null
}

export interface TaplioAnalyticsPost {
  id: string | null
  content: string | null
  createdAt: string | null
  mediaType: string | null
  mediaUrls: string[]
  tags: string[]
  impressions: number | null
  likes: number | null
  comments: number | null
  shares: number | null
}

export interface TaplioAnalyticsDay {
  date: string | null
  impressions: number | null
  likes: number | null
  comments: number | null
  shares: number | null
  followers: number | null
  profileViews: number | null
  connections: number | null
}

export interface TaplioCommentDraft {
  id: string | null
  status: string | null
  postUrn: string | null
  replyToCommentId: string | null
  commentUrn: string | null
  content: string | null
  scheduledFor: string | null
  failureReason: string | null
  createdAt: string | null
  updatedAt: string | null
}

export interface TaplioComment {
  commentUrn: string | null
  postUrn: string | null
  content: string | null
  postedAt: string | null
  impressions: number | null
  likes: number | null
  replies: number | null
}

export interface TaplioLike {
  postUrn: string | null
  url: string | null
  status: string | null
  scheduledFor: string | null
  failureReason: string | null
  createdAt: string | null
}

export interface TaplioConnection {
  username: string | null
  status: string | null
  scheduledFor: string | null
  skippedReason: string | null
  failureReason: string | null
  createdAt: string | null
}

export interface TaplioEngagementPost {
  postUrn: string | null
  url: string | null
  text: string | null
  contentType: string | null
  postedAt: string | null
  authorName: string | null
  authorHeadline: string | null
  authorProfileUrl: string | null
  authorFollowers: number | null
  likes: number | null
  comments: number | null
  shares: number | null
}

export interface TaplioEngagementComment {
  commentUrn: string | null
  postUrn: string | null
  text: string | null
  postedAt: string | null
  replyCount: number | null
  pinned: boolean | null
  commenterName: string | null
  commenterHeadline: string | null
  commenterProfileUrl: string | null
}

export interface TaplioInspiration {
  url: string | null
  content: string | null
  language: string | null
  publishedAt: string | null
  authorName: string | null
  authorHeadline: string | null
  authorProfileUrl: string | null
  authorFollowers: number | null
  likes: number | null
  comments: number | null
  shares: number | null
}

export interface TaplioCuratedFeed {
  id: string | null
  name: string | null
}

export interface TaplioDraftResponse extends ToolResponse {
  output: { draft: TaplioDraft }
}

export interface TaplioListPostDraftsResponse extends ToolResponse {
  output: { drafts: TaplioDraft[]; nextCursor: string | null }
}

export interface TaplioDeletePostDraftResponse extends ToolResponse {
  output: { draftId: string; deleted: boolean }
}

export interface TaplioPostResponse extends ToolResponse {
  output: { post: TaplioPost }
}

export interface TaplioListPostsResponse extends ToolResponse {
  output: { posts: TaplioPost[]; nextCursor: string | null }
}

export interface TaplioAnalyticsOverviewResponse extends ToolResponse {
  output: { from: string | null; to: string | null; days: TaplioAnalyticsDay[] }
}

export interface TaplioPostAnalyticsResponse extends ToolResponse {
  output: { postAnalytics: TaplioAnalyticsPost[]; nextCursor: string | null }
}

export interface TaplioSearchInspirationResponse extends ToolResponse {
  output: { inspirations: TaplioInspiration[]; nextCursor: string | null }
}

export interface TaplioListCuratedFeedsResponse extends ToolResponse {
  output: { feeds: TaplioCuratedFeed[] }
}

export interface TaplioFindPostsToCommentResponse extends ToolResponse {
  output: { engagementPosts: TaplioEngagementPost[]; nextCursor: string | null }
}

export interface TaplioFindCommentsToReplyResponse extends ToolResponse {
  output: { engagementComments: TaplioEngagementComment[]; nextCursor: string | null }
}

export interface TaplioCommentDraftResponse extends ToolResponse {
  output: { commentDraft: TaplioCommentDraft }
}

export interface TaplioListCommentDraftsResponse extends ToolResponse {
  output: { commentDrafts: TaplioCommentDraft[]; nextCursor: string | null }
}

export interface TaplioDeleteCommentDraftResponse extends ToolResponse {
  output: { commentDraftId: string; deleted: boolean }
}

export interface TaplioListCommentsResponse extends ToolResponse {
  output: { comments: TaplioComment[]; nextCursor: string | null }
}

export interface TaplioLikeResponse extends ToolResponse {
  output: { like: TaplioLike }
}

export interface TaplioConnectionResponse extends ToolResponse {
  output: { connection: TaplioConnection }
}

export interface TaplioListConnectionRequestsResponse extends ToolResponse {
  output: { connections: TaplioConnection[]; nextCursor: string | null }
}

const MEDIA_PROPERTIES = {
  id: { type: 'string', description: 'Media ID', nullable: true },
  type: {
    type: 'string',
    description: 'Media type: image, video, document, or carousel',
    nullable: true,
  },
  url: { type: 'string', description: 'Media URL', nullable: true },
  title: { type: 'string', description: 'Document title, for a PDF', nullable: true },
} as const satisfies Record<string, ToolOutputProperty>

const MEDIA_OUTPUT = {
  type: 'array',
  description: 'Attached media',
  items: { type: 'object', properties: MEDIA_PROPERTIES },
} as const satisfies ToolOutputProperty

export const TAPLIO_DRAFT_PROPERTIES = {
  id: { type: 'string', description: 'Post draft ID', nullable: true },
  status: { type: 'string', description: 'Always draft', nullable: true },
  content: { type: 'string', description: 'Post text', nullable: true },
  media: MEDIA_OUTPUT,
  createdAt: { type: 'string', description: 'Creation timestamp', nullable: true },
  updatedAt: { type: 'string', description: 'Last update timestamp', nullable: true },
} as const satisfies Record<string, ToolOutputProperty>

export const TAPLIO_POST_PROPERTIES = {
  id: {
    type: 'string',
    description: 'Post ID: the draft ID while scheduled, the LinkedIn urn once sent',
    nullable: true,
  },
  status: {
    type: 'string',
    description: 'Post status: scheduled, sending, or sent',
    nullable: true,
  },
  content: { type: 'string', description: 'Post text', nullable: true },
  url: { type: 'string', description: 'LinkedIn URL of the published post', nullable: true },
  mediaType: {
    type: 'string',
    description: 'Media type: text, image, video, document, or article',
    nullable: true,
  },
  media: MEDIA_OUTPUT,
  createdAt: { type: 'string', description: 'Creation timestamp', nullable: true },
  scheduledFor: { type: 'string', description: 'Scheduled publish time', nullable: true },
  sentAt: { type: 'string', description: 'Time the post went live on LinkedIn', nullable: true },
} as const satisfies Record<string, ToolOutputProperty>

export const TAPLIO_ANALYTICS_POST_PROPERTIES = {
  id: { type: 'string', description: 'LinkedIn post urn', nullable: true },
  content: { type: 'string', description: 'Post text', nullable: true },
  createdAt: { type: 'string', description: 'Publication timestamp', nullable: true },
  mediaType: { type: 'string', description: 'Media type', nullable: true },
  mediaUrls: {
    type: 'array',
    description: 'Media URLs',
    items: { type: 'string', description: 'Media URL' },
  },
  tags: {
    type: 'array',
    description: 'Taplio tags',
    items: { type: 'string', description: 'Tag' },
  },
  impressions: { type: 'number', description: 'Impressions', nullable: true },
  likes: { type: 'number', description: 'Likes', nullable: true },
  comments: { type: 'number', description: 'Comments', nullable: true },
  shares: { type: 'number', description: 'Reposts', nullable: true },
} as const satisfies Record<string, ToolOutputProperty>

export const TAPLIO_ANALYTICS_DAY_PROPERTIES = {
  date: { type: 'string', description: 'Day (YYYY-MM-DD)', nullable: true },
  impressions: { type: 'number', description: 'Impressions', nullable: true },
  likes: { type: 'number', description: 'Likes', nullable: true },
  comments: { type: 'number', description: 'Comments', nullable: true },
  shares: { type: 'number', description: 'Reposts', nullable: true },
  followers: { type: 'number', description: 'Follower count', nullable: true },
  profileViews: { type: 'number', description: 'Profile views', nullable: true },
  connections: { type: 'number', description: 'Connection count', nullable: true },
} as const satisfies Record<string, ToolOutputProperty>

export const TAPLIO_COMMENT_DRAFT_PROPERTIES = {
  id: { type: 'string', description: 'Comment draft ID', nullable: true },
  status: {
    type: 'string',
    description: 'Status: draft, pending, posted, failed, or cancelled',
    nullable: true,
  },
  postUrn: { type: 'string', description: 'LinkedIn post urn', nullable: true },
  replyToCommentId: {
    type: 'string',
    description: 'Comment urn this draft replies to, if any',
    nullable: true,
  },
  commentUrn: { type: 'string', description: 'Urn of the posted comment', nullable: true },
  content: { type: 'string', description: 'Comment text', nullable: true },
  scheduledFor: { type: 'string', description: 'When Taplio will post it', nullable: true },
  failureReason: { type: 'string', description: 'Why posting failed', nullable: true },
  createdAt: { type: 'string', description: 'Creation timestamp', nullable: true },
  updatedAt: { type: 'string', description: 'Last update timestamp', nullable: true },
} as const satisfies Record<string, ToolOutputProperty>

export const TAPLIO_COMMENT_PROPERTIES = {
  commentUrn: { type: 'string', description: 'LinkedIn comment urn', nullable: true },
  postUrn: { type: 'string', description: 'LinkedIn post urn', nullable: true },
  content: { type: 'string', description: 'Comment text', nullable: true },
  postedAt: { type: 'string', description: 'Posting timestamp', nullable: true },
  impressions: { type: 'number', description: 'Impressions', nullable: true },
  likes: { type: 'number', description: 'Likes', nullable: true },
  replies: { type: 'number', description: 'Replies', nullable: true },
} as const satisfies Record<string, ToolOutputProperty>

export const TAPLIO_LIKE_PROPERTIES = {
  postUrn: { type: 'string', description: 'LinkedIn post or comment urn', nullable: true },
  url: { type: 'string', description: 'LinkedIn URL', nullable: true },
  status: {
    type: 'string',
    description: 'Status: pending, liked, failed, or cancelled',
    nullable: true,
  },
  scheduledFor: { type: 'string', description: 'When Taplio will send it', nullable: true },
  failureReason: { type: 'string', description: 'Why it failed', nullable: true },
  createdAt: { type: 'string', description: 'Creation timestamp', nullable: true },
} as const satisfies Record<string, ToolOutputProperty>

export const TAPLIO_CONNECTION_PROPERTIES = {
  username: { type: 'string', description: 'LinkedIn username', nullable: true },
  status: {
    type: 'string',
    description: 'Status: pending, sent, skipped, failed, or cancelled',
    nullable: true,
  },
  scheduledFor: { type: 'string', description: 'When Taplio will send it', nullable: true },
  skippedReason: { type: 'string', description: 'Why it was skipped', nullable: true },
  failureReason: { type: 'string', description: 'Why it failed', nullable: true },
  createdAt: { type: 'string', description: 'Creation timestamp', nullable: true },
} as const satisfies Record<string, ToolOutputProperty>

export const TAPLIO_ENGAGEMENT_POST_PROPERTIES = {
  postUrn: { type: 'string', description: 'LinkedIn post urn', nullable: true },
  url: { type: 'string', description: 'LinkedIn post URL', nullable: true },
  text: { type: 'string', description: 'Post text', nullable: true },
  contentType: { type: 'string', description: 'Content type', nullable: true },
  postedAt: { type: 'string', description: 'Posting timestamp', nullable: true },
  authorName: { type: 'string', description: 'Author name', nullable: true },
  authorHeadline: { type: 'string', description: 'Author headline', nullable: true },
  authorProfileUrl: { type: 'string', description: 'Author profile URL', nullable: true },
  authorFollowers: { type: 'number', description: 'Author follower count', nullable: true },
  likes: { type: 'number', description: 'Likes', nullable: true },
  comments: { type: 'number', description: 'Comments', nullable: true },
  shares: { type: 'number', description: 'Reposts', nullable: true },
} as const satisfies Record<string, ToolOutputProperty>

export const TAPLIO_ENGAGEMENT_COMMENT_PROPERTIES = {
  commentUrn: { type: 'string', description: 'LinkedIn comment urn', nullable: true },
  postUrn: { type: 'string', description: 'LinkedIn post urn', nullable: true },
  text: { type: 'string', description: 'Comment text', nullable: true },
  postedAt: { type: 'string', description: 'Posting timestamp', nullable: true },
  replyCount: { type: 'number', description: 'Replies', nullable: true },
  pinned: { type: 'boolean', description: 'Whether the comment is pinned', nullable: true },
  commenterName: { type: 'string', description: 'Commenter name', nullable: true },
  commenterHeadline: { type: 'string', description: 'Commenter headline', nullable: true },
  commenterProfileUrl: { type: 'string', description: 'Commenter profile URL', nullable: true },
} as const satisfies Record<string, ToolOutputProperty>

export const TAPLIO_INSPIRATION_PROPERTIES = {
  url: { type: 'string', description: 'LinkedIn post URL', nullable: true },
  content: { type: 'string', description: 'Post text', nullable: true },
  language: { type: 'string', description: 'Language code', nullable: true },
  publishedAt: { type: 'string', description: 'Publication timestamp', nullable: true },
  authorName: { type: 'string', description: 'Author name', nullable: true },
  authorHeadline: { type: 'string', description: 'Author headline', nullable: true },
  authorProfileUrl: { type: 'string', description: 'Author profile URL', nullable: true },
  authorFollowers: { type: 'number', description: 'Author follower count', nullable: true },
  likes: { type: 'number', description: 'Likes', nullable: true },
  comments: { type: 'number', description: 'Comments', nullable: true },
  shares: { type: 'number', description: 'Reposts', nullable: true },
} as const satisfies Record<string, ToolOutputProperty>

export const TAPLIO_CURATED_FEED_PROPERTIES = {
  id: { type: 'string', description: 'Feed ID', nullable: true },
  name: { type: 'string', description: 'Feed name, to pass as Curated Feed', nullable: true },
} as const satisfies Record<string, ToolOutputProperty>
