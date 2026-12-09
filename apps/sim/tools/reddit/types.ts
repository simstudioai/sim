import type { OutputProperty, ToolResponse } from '@/tools/types'

/**
 * Shared output property definitions for Reddit API responses.
 * Based on official Reddit API documentation: https://github.com/reddit-archive/reddit/wiki/JSON
 */

/**
 * Simplified post output properties for listing responses (most commonly used fields)
 */
export const POST_LISTING_OUTPUT_PROPERTIES = {
  id: { type: 'string', description: 'Post ID' },
  name: { type: 'string', description: 'Thing fullname (t3_xxxxx)' },
  title: { type: 'string', description: 'Post title' },
  author: { type: 'string', description: 'Author username' },
  url: { type: 'string', description: 'Post URL' },
  permalink: { type: 'string', description: 'Reddit permalink' },
  score: { type: 'number', description: 'Post score (upvotes - downvotes)' },
  num_comments: { type: 'number', description: 'Number of comments' },
  created_utc: { type: 'number', description: 'Creation timestamp (UTC)' },
  is_self: { type: 'boolean', description: 'Whether this is a text post' },
  selftext: { type: 'string', description: 'Text content for self posts' },
  thumbnail: { type: 'string', description: 'Thumbnail URL' },
  subreddit: { type: 'string', description: 'Subreddit name' },
} as const satisfies Record<string, OutputProperty>

/**
 * Simplified comment output properties for listing responses
 */
export const COMMENT_LISTING_OUTPUT_PROPERTIES = {
  id: { type: 'string', description: 'Comment ID' },
  name: { type: 'string', description: 'Thing fullname (t1_xxxxx)' },
  author: { type: 'string', description: 'Comment author' },
  body: { type: 'string', description: 'Comment text' },
  score: { type: 'number', description: 'Comment score' },
  created_utc: { type: 'number', description: 'Creation timestamp' },
  permalink: { type: 'string', description: 'Comment permalink' },
} as const satisfies Record<string, OutputProperty>

export interface RedditPost {
  id: string
  name: string
  title: string
  author: string
  url: string
  permalink: string
  created_utc: number
  score: number
  num_comments: number
  selftext?: string
  thumbnail?: string
  is_self: boolean
  subreddit: string
}

export interface RedditComment {
  id: string
  name: string
  author: string
  body: string
  created_utc: number
  score: number
  permalink: string
  replies: RedditComment[]
}

interface RedditMessage {
  id: string
  name: string
  author: string
  dest: string
  subject: string
  body: string
  created_utc: number
  new: boolean
  was_comment: boolean
  context: string
  distinguished: string | null
}

export interface RedditHotPostsResponse extends ToolResponse {
  output: {
    subreddit: string
    posts: RedditPost[]
    after: string | null
    before: string | null
  }
}

export interface RedditPostsParams {
  subreddit: string
  sort?: 'hot' | 'new' | 'top' | 'rising' | 'controversial'
  limit?: number
  time?: 'hour' | 'day' | 'week' | 'month' | 'year' | 'all'
  after?: string
  before?: string
  count?: number
  show?: string
  sr_detail?: boolean
  g?: string
  accessToken?: string
}

export interface RedditPostsResponse extends ToolResponse {
  output: {
    subreddit: string
    posts: RedditPost[]
    after: string | null
    before: string | null
  }
}

export interface RedditCommentsParams {
  postId: string
  subreddit: string
  sort?: 'confidence' | 'top' | 'new' | 'controversial' | 'old' | 'random' | 'qa'
  limit?: number
  depth?: number
  context?: number
  showedits?: boolean
  showmore?: boolean
  threaded?: boolean
  truncate?: number
  comment?: string
  accessToken?: string
}

export interface RedditCommentsResponse extends ToolResponse {
  output: {
    post: {
      id: string
      name: string
      title: string
      author: string
      selftext?: string
      created_utc: number
      score: number
      permalink: string
    }
    comments: RedditComment[]
  }
}

export interface RedditControversialParams {
  subreddit: string
  time?: 'hour' | 'day' | 'week' | 'month' | 'year' | 'all'
  limit?: number
  after?: string
  before?: string
  count?: number
  show?: string
  sr_detail?: boolean
  accessToken?: string
}

export interface RedditSearchParams {
  subreddit: string
  query: string
  sort?: 'relevance' | 'hot' | 'top' | 'new' | 'comments'
  time?: 'hour' | 'day' | 'week' | 'month' | 'year' | 'all'
  limit?: number
  after?: string
  before?: string
  count?: number
  show?: string
  restrict_sr?: boolean
  type?: 'link' | 'sr' | 'user'
  sr_detail?: boolean
  accessToken?: string
}

export interface RedditSubmitParams {
  subreddit: string
  title: string
  text?: string
  url?: string
  nsfw?: boolean
  spoiler?: boolean
  send_replies?: boolean
  flair_id?: string
  flair_text?: string
  collection_id?: string
  accessToken?: string
}

export interface RedditVoteParams {
  id: string
  dir: 1 | 0 | -1
  accessToken?: string
}

export interface RedditSaveParams {
  id: string
  category?: string
  accessToken?: string
}

export interface RedditReplyParams {
  parent_id: string
  text: string
  return_rtjson?: boolean
  accessToken?: string
}

export interface RedditEditParams {
  thing_id: string
  text: string
  accessToken?: string
}

export interface RedditDeleteParams {
  id: string
  accessToken?: string
}

export interface RedditSubscribeParams {
  subreddit: string
  action: 'sub' | 'unsub'
  accessToken?: string
}

export interface RedditGetMeParams {
  accessToken?: string
}

export interface RedditGetUserParams {
  username: string
  accessToken?: string
}

export interface RedditSendMessageParams {
  to: string
  subject: string
  text: string
  from_sr?: string
  accessToken?: string
}

export interface RedditGetMessagesParams {
  where?: 'inbox' | 'unread' | 'sent' | 'messages' | 'comments' | 'selfreply' | 'mentions'
  limit?: number
  after?: string
  before?: string
  mark?: boolean
  count?: number
  show?: string
  accessToken?: string
}

export interface RedditGetSubredditInfoParams {
  subreddit: string
  accessToken?: string
}

export interface RedditWriteResponse extends ToolResponse {
  output: {
    success: boolean
    message?: string
    data?: any
  }
}

export interface RedditUserResponse extends ToolResponse {
  output: {
    id: string
    name: string
    created_utc: number
    link_karma: number
    comment_karma: number
    total_karma: number
    is_gold: boolean
    is_mod: boolean
    has_verified_email: boolean
    icon_img: string
  }
}

export interface RedditMessagesResponse extends ToolResponse {
  output: {
    messages: RedditMessage[]
    after: string | null
    before: string | null
  }
}

export interface RedditSubredditInfoResponse extends ToolResponse {
  output: {
    id: string
    name: string
    display_name: string
    title: string
    description: string
    public_description: string
    subscribers: number
    accounts_active: number
    created_utc: number
    over18: boolean
    lang: string
    subreddit_type: string
    url: string
    icon_img: string | null
    banner_img: string | null
  }
}
