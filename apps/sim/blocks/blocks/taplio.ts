import { TaplioIcon } from '@/components/icons'
import { AuthMode, type BlockConfig, type BlockMeta, IntegrationType } from '@/blocks/types'
import { blockFieldOrToolArg, mapperOperation, parseOptionalNumberInput } from '@/blocks/utils'

const DRAFT_ID_OPERATIONS = [
  'taplio_get_post_draft',
  'taplio_update_post_draft',
  'taplio_delete_post_draft',
  'taplio_attach_media',
  'taplio_schedule_post',
  'taplio_publish_post',
]
const CONTENT_OPERATIONS = [
  'taplio_create_post_draft',
  'taplio_update_post_draft',
  'taplio_create_comment_draft',
  'taplio_update_comment_draft',
]
const POST_ID_OPERATIONS = ['taplio_get_post', 'taplio_unschedule_post']
const DATE_RANGE_OPERATIONS = [
  'taplio_list_posts',
  'taplio_get_analytics_overview',
  'taplio_get_post_analytics',
]
const POST_URN_REQUIRED_OPERATIONS = [
  'taplio_create_comment_draft',
  'taplio_like_post',
  'taplio_get_like',
  'taplio_cancel_like',
]
const COMMENT_DRAFT_ID_OPERATIONS = [
  'taplio_get_comment_draft',
  'taplio_update_comment_draft',
  'taplio_delete_comment_draft',
  'taplio_send_comment_draft',
  'taplio_cancel_comment',
]
const USERNAME_OPERATIONS = [
  'taplio_send_connection_request',
  'taplio_get_connection_request',
  'taplio_cancel_connection_request',
]
const LIST_OPERATIONS = [
  'taplio_list_post_drafts',
  'taplio_list_posts',
  'taplio_get_post_analytics',
  'taplio_search_inspiration',
  'taplio_find_posts_to_comment',
  'taplio_find_comments_to_reply',
  'taplio_list_comment_drafts',
  'taplio_list_comments',
  'taplio_list_connection_requests',
]
const INSPIRATION = 'taplio_search_inspiration'

export const TaplioBlock: BlockConfig = {
  type: 'taplio',
  name: 'Taplio',
  description: 'Write, schedule, and engage on LinkedIn with Taplio',
  authMode: AuthMode.ApiKey,
  longDescription:
    'Create and update LinkedIn post drafts, attach media, schedule or publish posts, read account and post analytics, search the Taplio inspiration library, find posts and comments worth engaging with, and queue comments, likes, and connection requests that stay cancellable until Taplio sends them.',
  docsLink: 'https://docs.sim.ai/integrations/taplio',
  category: 'tools',
  integrationType: IntegrationType.Marketing,
  bgColor: '#3556E6',
  icon: TaplioIcon,
  canvasPresentation: {
    defaultTitle: 'Taplio',
    sentences: {
      byOperation: {
        taplio_create_post_draft: [
          { text: 'Draft a LinkedIn post saying', field: 'content', core: true },
        ],
        taplio_get_post_draft: [{ text: 'Read post draft', field: 'draftId', core: true }],
        taplio_list_post_drafts: ['List post drafts'],
        taplio_update_post_draft: [
          { text: 'Update post draft', field: 'draftId', core: true },
          { text: 'to say', field: 'content' },
        ],
        taplio_delete_post_draft: [{ text: 'Delete post draft', field: 'draftId', core: true }],
        taplio_attach_media: [
          { text: 'Attach', field: 'mediaUrl', core: true },
          { text: 'to post draft', field: 'draftId' },
        ],
        taplio_schedule_post: [
          { text: 'Schedule post draft', field: 'draftId', core: true },
          { text: 'for', field: 'scheduledFor' },
        ],
        taplio_publish_post: [{ text: 'Publish post draft', field: 'draftId', core: true }],
        taplio_unschedule_post: [{ text: 'Unschedule post', field: 'postId', core: true }],
        taplio_get_post: [{ text: 'Read post', field: 'postId', core: true }],
        taplio_list_posts: ['List posts', { text: 'with status', field: 'postStatus' }],
        taplio_get_analytics_overview: [
          'Read LinkedIn account analytics',
          { text: ', since', field: 'from' },
          { text: ', until', field: 'to' },
        ],
        taplio_get_post_analytics: [
          'Read LinkedIn post analytics',
          { text: ', since', field: 'from' },
          { text: ', until', field: 'to' },
        ],
        taplio_search_inspiration: [{ text: 'Search inspiration for', field: 'query', core: true }],
        taplio_list_curated_feeds: ['List curated feeds'],
        taplio_find_posts_to_comment: [
          'Find posts worth a comment',
          { text: 'in', field: 'source' },
        ],
        taplio_find_comments_to_reply: [
          { text: 'Find comments to reply to on', field: 'postIds', core: true },
        ],
        taplio_create_comment_draft: [
          { text: 'Draft a comment on', field: 'postUrn', core: true },
          { text: 'saying', field: 'content' },
        ],
        taplio_get_comment_draft: [
          { text: 'Read comment draft', field: 'commentDraftId', core: true },
        ],
        taplio_list_comment_drafts: [
          'List comment drafts',
          { text: 'with status', field: 'commentDraftStatus' },
        ],
        taplio_update_comment_draft: [
          { text: 'Update comment draft', field: 'commentDraftId', core: true },
          { text: 'to say', field: 'content' },
        ],
        taplio_delete_comment_draft: [
          { text: 'Delete comment draft', field: 'commentDraftId', core: true },
        ],
        taplio_send_comment_draft: [
          { text: 'Send comment draft', field: 'commentDraftId', core: true },
        ],
        taplio_cancel_comment: [
          { text: 'Cancel queued comment', field: 'commentDraftId', core: true },
        ],
        taplio_list_comments: ['List posted comments', { text: 'on', field: 'postUrn' }],
        taplio_like_post: [{ text: 'Like', field: 'postUrn', core: true }],
        taplio_get_like: [{ text: 'Read the like on', field: 'postUrn', core: true }],
        taplio_cancel_like: [{ text: 'Cancel the like on', field: 'postUrn', core: true }],
        taplio_send_connection_request: [
          { text: 'Send a connection request to', field: 'username', core: true },
        ],
        taplio_get_connection_request: [
          { text: 'Read the connection request to', field: 'username', core: true },
        ],
        taplio_cancel_connection_request: [
          { text: 'Cancel the connection request to', field: 'username', core: true },
        ],
        taplio_list_connection_requests: ['List connection requests'],
      },
    },
  },
  subBlocks: [
    {
      id: 'operation',
      title: 'Operation',
      type: 'dropdown',
      options: [
        { label: 'Create Post Draft', id: 'taplio_create_post_draft' },
        { label: 'Get Post Draft', id: 'taplio_get_post_draft' },
        { label: 'List Post Drafts', id: 'taplio_list_post_drafts' },
        { label: 'Update Post Draft', id: 'taplio_update_post_draft' },
        { label: 'Delete Post Draft', id: 'taplio_delete_post_draft' },
        { label: 'Attach Media', id: 'taplio_attach_media' },
        { label: 'Schedule Post', id: 'taplio_schedule_post' },
        { label: 'Publish Post Now', id: 'taplio_publish_post' },
        { label: 'Unschedule Post', id: 'taplio_unschedule_post' },
        { label: 'Get Post', id: 'taplio_get_post' },
        { label: 'List Posts', id: 'taplio_list_posts' },
        { label: 'Get Analytics Overview', id: 'taplio_get_analytics_overview' },
        { label: 'Get Post Analytics', id: 'taplio_get_post_analytics' },
        { label: 'Search Inspiration', id: 'taplio_search_inspiration' },
        { label: 'List Curated Feeds', id: 'taplio_list_curated_feeds' },
        { label: 'Find Posts to Comment On', id: 'taplio_find_posts_to_comment' },
        { label: 'Find Comments to Reply To', id: 'taplio_find_comments_to_reply' },
        { label: 'Create Comment Draft', id: 'taplio_create_comment_draft' },
        { label: 'Get Comment Draft', id: 'taplio_get_comment_draft' },
        { label: 'List Comment Drafts', id: 'taplio_list_comment_drafts' },
        { label: 'Update Comment Draft', id: 'taplio_update_comment_draft' },
        { label: 'Delete Comment Draft', id: 'taplio_delete_comment_draft' },
        { label: 'Send Comment Draft', id: 'taplio_send_comment_draft' },
        { label: 'Cancel Queued Comment', id: 'taplio_cancel_comment' },
        { label: 'List Posted Comments', id: 'taplio_list_comments' },
        { label: 'Like Post', id: 'taplio_like_post' },
        { label: 'Get Like', id: 'taplio_get_like' },
        { label: 'Cancel Queued Like', id: 'taplio_cancel_like' },
        { label: 'Send Connection Request', id: 'taplio_send_connection_request' },
        { label: 'Get Connection Request', id: 'taplio_get_connection_request' },
        { label: 'Cancel Connection Request', id: 'taplio_cancel_connection_request' },
        { label: 'List Connection Requests', id: 'taplio_list_connection_requests' },
      ],
      value: () => 'taplio_list_post_drafts',
    },
    {
      id: 'credential',
      title: 'Taplio Account',
      type: 'oauth-input',
      serviceId: 'taplio',
      credentialKind: 'service-account',
      canonicalParamId: 'oauthCredential',
      mode: 'basic',
      placeholder: 'Select Taplio credential',
      required: true,
    },
    {
      id: 'manualCredential',
      title: 'Taplio Account',
      type: 'short-input',
      canonicalParamId: 'oauthCredential',
      mode: 'advanced',
      placeholder: 'Enter credential ID',
      required: true,
    },
    {
      id: 'draftId',
      title: 'Draft ID',
      type: 'short-input',
      condition: { field: 'operation', value: DRAFT_ID_OPERATIONS },
      placeholder: 'Post draft ID',
      required: true,
      canvasNoun: 'a draft',
    },
    {
      id: 'content',
      title: 'Text',
      type: 'long-input',
      condition: { field: 'operation', value: CONTENT_OPERATIONS },
      placeholder: 'Enter the text (up to 3,000 characters for a post, 1,250 for a comment)',
      required: true,
      canvasNoun: 'the text',
    },
    {
      id: 'mediaUrl',
      title: 'Media URL',
      type: 'short-input',
      condition: { field: 'operation', value: 'taplio_attach_media' },
      placeholder: 'https://example.com/image.png',
      required: true,
      canvasNoun: 'media',
    },
    {
      id: 'documentTitle',
      title: 'Document Title',
      type: 'short-input',
      condition: { field: 'operation', value: 'taplio_attach_media' },
      placeholder: 'Defaults to the file name (PDF only)',
      mode: 'advanced',
    },
    {
      id: 'scheduledFor',
      title: 'Publish At',
      type: 'short-input',
      condition: { field: 'operation', value: 'taplio_schedule_post' },
      placeholder: '2027-01-15T08:00:00Z',
      required: true,
      wandConfig: {
        enabled: true,
        prompt:
          'Generate an ISO 8601 timestamp with timezone for when the LinkedIn post should go live. Return ONLY the timestamp string.',
        placeholder: 'For example, next Tuesday at 9am Paris time',
        generationType: 'timestamp',
      },
    },
    {
      id: 'postId',
      title: 'Post ID',
      type: 'short-input',
      condition: { field: 'operation', value: POST_ID_OPERATIONS },
      placeholder: 'Scheduled post ID or published post urn',
      required: true,
      canvasNoun: 'a post',
    },
    {
      id: 'postStatus',
      title: 'Status',
      type: 'dropdown',
      condition: { field: 'operation', value: 'taplio_list_posts' },
      options: [
        { label: 'Any', id: '' },
        { label: 'Scheduled', id: 'scheduled' },
        { label: 'Sending', id: 'sending' },
        { label: 'Sent', id: 'sent' },
      ],
      value: () => '',
    },
    {
      id: 'from',
      title: 'From',
      type: 'short-input',
      condition: { field: 'operation', value: DATE_RANGE_OPERATIONS },
      placeholder: '2026-11-01',
      wandConfig: {
        enabled: true,
        prompt: 'Generate a date in YYYY-MM-DD format. Return ONLY the date.',
        placeholder: 'For example, 30 days ago',
        generationType: 'timestamp',
      },
    },
    {
      id: 'to',
      title: 'To',
      type: 'short-input',
      condition: { field: 'operation', value: DATE_RANGE_OPERATIONS },
      placeholder: '2026-11-30',
      wandConfig: {
        enabled: true,
        prompt: 'Generate a date in YYYY-MM-DD format. Return ONLY the date.',
        placeholder: 'For example, yesterday',
        generationType: 'timestamp',
      },
    },
    {
      id: 'query',
      title: 'Keywords',
      type: 'short-input',
      condition: { field: 'operation', value: INSPIRATION },
      placeholder: 'hiring, founder story',
      required: true,
      canvasNoun: 'a topic',
    },
    {
      id: 'language',
      title: 'Language',
      type: 'short-input',
      condition: { field: 'operation', value: INSPIRATION },
      placeholder: 'en',
      mode: 'advanced',
    },
    {
      id: 'author',
      title: 'Author',
      type: 'short-input',
      condition: { field: 'operation', value: INSPIRATION },
      placeholder: 'Author name',
      mode: 'advanced',
    },
    {
      id: 'minLikes',
      title: 'Minimum Likes',
      type: 'short-input',
      condition: { field: 'operation', value: INSPIRATION },
      placeholder: '0 to 1000',
      mode: 'advanced',
    },
    {
      id: 'minComments',
      title: 'Minimum Comments',
      type: 'short-input',
      condition: { field: 'operation', value: INSPIRATION },
      placeholder: '0 to 1000',
      mode: 'advanced',
    },
    {
      id: 'maxDaysOld',
      title: 'Maximum Age (Days)',
      type: 'short-input',
      condition: { field: 'operation', value: INSPIRATION },
      placeholder: '1 to 365',
      mode: 'advanced',
    },
    {
      id: 'source',
      title: 'Source',
      type: 'dropdown',
      condition: { field: 'operation', value: 'taplio_find_posts_to_comment' },
      options: [
        { label: 'My recent posts', id: 'my_posts' },
        { label: 'A curated feed', id: 'curated_feed' },
        { label: 'My For You selection', id: 'for_you' },
      ],
      value: () => 'my_posts',
    },
    {
      id: 'feed',
      title: 'Curated Feed',
      type: 'short-input',
      condition: {
        field: 'operation',
        value: 'taplio_find_posts_to_comment',
        and: { field: 'source', value: 'curated_feed' },
      },
      placeholder: 'Defaults to LinkedIn Growth (see List Curated Feeds)',
    },
    {
      id: 'postIds',
      title: 'Posts',
      type: 'long-input',
      condition: { field: 'operation', value: 'taplio_find_comments_to_reply' },
      placeholder: '1 to 10 LinkedIn post URLs or urns, separated by commas',
      required: true,
      canvasNoun: 'posts',
    },
    {
      id: 'postUrn',
      title: 'Post',
      type: 'short-input',
      condition: {
        field: 'operation',
        value: [...POST_URN_REQUIRED_OPERATIONS, 'taplio_list_comments'],
      },
      required: { field: 'operation', value: POST_URN_REQUIRED_OPERATIONS },
      placeholder: 'urn:li:activity:7361375991576829952 or the post URL',
      canvasNoun: 'a post',
    },
    {
      id: 'replyToCommentId',
      title: 'Reply To Comment',
      type: 'short-input',
      condition: { field: 'operation', value: 'taplio_create_comment_draft' },
      placeholder: 'Comment urn (leave empty to comment on the post)',
      mode: 'advanced',
    },
    {
      id: 'commentDraftId',
      title: 'Comment Draft ID',
      type: 'short-input',
      condition: { field: 'operation', value: COMMENT_DRAFT_ID_OPERATIONS },
      placeholder: 'Comment draft ID',
      required: true,
      canvasNoun: 'a comment draft',
    },
    {
      id: 'commentDraftStatus',
      title: 'Status',
      type: 'dropdown',
      condition: { field: 'operation', value: 'taplio_list_comment_drafts' },
      options: [
        { label: 'Any', id: '' },
        { label: 'Draft', id: 'draft' },
        { label: 'Pending', id: 'pending' },
        { label: 'Posted', id: 'posted' },
        { label: 'Failed', id: 'failed' },
        { label: 'Cancelled', id: 'cancelled' },
      ],
      value: () => '',
    },
    {
      id: 'username',
      title: 'LinkedIn Username',
      type: 'short-input',
      condition: { field: 'operation', value: USERNAME_OPERATIONS },
      placeholder: 'jane-doe (from linkedin.com/in/jane-doe)',
      required: true,
      canvasNoun: 'a member',
    },
    {
      id: 'limit',
      title: 'Max Results',
      type: 'short-input',
      condition: { field: 'operation', value: LIST_OPERATIONS },
      placeholder: '1 to 50 (defaults to 20)',
      mode: 'advanced',
    },
    {
      id: 'cursor',
      title: 'Cursor',
      type: 'short-input',
      condition: { field: 'operation', value: LIST_OPERATIONS },
      placeholder: 'nextCursor from a previous call',
      mode: 'advanced',
    },
  ],
  tools: {
    access: [
      'taplio_create_post_draft',
      'taplio_get_post_draft',
      'taplio_list_post_drafts',
      'taplio_update_post_draft',
      'taplio_delete_post_draft',
      'taplio_attach_media',
      'taplio_schedule_post',
      'taplio_publish_post',
      'taplio_unschedule_post',
      'taplio_get_post',
      'taplio_list_posts',
      'taplio_get_analytics_overview',
      'taplio_get_post_analytics',
      'taplio_search_inspiration',
      'taplio_list_curated_feeds',
      'taplio_find_posts_to_comment',
      'taplio_find_comments_to_reply',
      'taplio_create_comment_draft',
      'taplio_get_comment_draft',
      'taplio_list_comment_drafts',
      'taplio_update_comment_draft',
      'taplio_delete_comment_draft',
      'taplio_send_comment_draft',
      'taplio_cancel_comment',
      'taplio_list_comments',
      'taplio_like_post',
      'taplio_get_like',
      'taplio_cancel_like',
      'taplio_send_connection_request',
      'taplio_get_connection_request',
      'taplio_cancel_connection_request',
      'taplio_list_connection_requests',
    ],
    config: {
      tool: (params) => params.operation,
      params: (params, context) => {
        const operation = mapperOperation(params, context)
        const isList = LIST_OPERATIONS.includes(operation)
        const isInspiration = operation === INSPIRATION
        return {
          ...params,
          status:
            operation === 'taplio_list_posts'
              ? blockFieldOrToolArg(context, params.postStatus, params.status) || undefined
              : operation === 'taplio_list_comment_drafts'
                ? blockFieldOrToolArg(context, params.commentDraftStatus, params.status) ||
                  undefined
                : undefined,
          limit: isList
            ? parseOptionalNumberInput(params.limit, 'Max Results', {
                integer: true,
                min: 1,
                max: 50,
              })
            : undefined,
          minLikes: isInspiration
            ? parseOptionalNumberInput(params.minLikes, 'Minimum Likes', {
                integer: true,
                min: 0,
                max: 1000,
              })
            : undefined,
          minComments: isInspiration
            ? parseOptionalNumberInput(params.minComments, 'Minimum Comments', {
                integer: true,
                min: 0,
                max: 1000,
              })
            : undefined,
          maxDaysOld: isInspiration
            ? parseOptionalNumberInput(params.maxDaysOld, 'Maximum Age (Days)', {
                integer: true,
                min: 1,
                max: 365,
              })
            : undefined,
        }
      },
    },
  },
  inputs: {
    operation: { type: 'string', description: 'Operation to perform' },
    oauthCredential: { type: 'string', description: 'Saved Taplio API-key credential ID' },
    draftId: { type: 'string', description: 'Post draft ID' },
    content: { type: 'string', description: 'Post or comment text' },
    mediaUrl: { type: 'string', description: 'Public media URL' },
    documentTitle: { type: 'string', description: 'PDF title' },
    scheduledFor: { type: 'string', description: 'Publish time (ISO 8601)' },
    postId: { type: 'string', description: 'Scheduled post ID or published post urn' },
    postStatus: { type: 'string', description: 'Post status filter' },
    from: { type: 'string', description: 'Start date' },
    to: { type: 'string', description: 'End date' },
    query: { type: 'string', description: 'Inspiration keywords' },
    language: { type: 'string', description: 'Language code' },
    author: { type: 'string', description: 'Author name' },
    minLikes: { type: 'number', description: 'Minimum likes' },
    minComments: { type: 'number', description: 'Minimum comments' },
    maxDaysOld: { type: 'number', description: 'Maximum post age in days' },
    source: { type: 'string', description: 'Where to find posts to comment on' },
    feed: { type: 'string', description: 'Curated feed name' },
    postIds: { type: 'string', description: 'LinkedIn post URLs or urns' },
    postUrn: { type: 'string', description: 'LinkedIn post urn or URL' },
    replyToCommentId: { type: 'string', description: 'Comment urn to reply to' },
    commentDraftId: { type: 'string', description: 'Comment draft ID' },
    commentDraftStatus: { type: 'string', description: 'Comment draft status filter' },
    username: { type: 'string', description: 'LinkedIn username' },
    limit: { type: 'number', description: 'Maximum number of results' },
    cursor: { type: 'string', description: 'Pagination cursor' },
  },
  outputs: {
    draft: {
      type: 'json',
      description: 'Post draft (id, status, content, media, createdAt, updatedAt)',
    },
    drafts: { type: 'array', description: 'Post drafts' },
    draftId: { type: 'string', description: 'ID of the deleted post draft' },
    deleted: { type: 'boolean', description: 'Whether the draft was deleted' },
    post: {
      type: 'json',
      description:
        'Post (id, status, content, url, mediaType, media, createdAt, scheduledFor, sentAt)',
    },
    posts: { type: 'array', description: 'Posts' },
    from: { type: 'string', description: 'Start of the analytics range' },
    to: { type: 'string', description: 'End of the analytics range' },
    days: {
      type: 'array',
      description:
        'Daily account metrics (date, impressions, likes, comments, shares, followers, profileViews, connections)',
    },
    postAnalytics: { type: 'array', description: 'Published posts with their metrics' },
    inspirations: { type: 'array', description: 'High-performing LinkedIn posts' },
    feeds: { type: 'array', description: 'Curated feeds (id, name)' },
    engagementPosts: { type: 'array', description: 'Posts worth commenting on' },
    engagementComments: { type: 'array', description: 'Comments worth a reply' },
    commentDraft: {
      type: 'json',
      description: 'Comment draft (id, status, postUrn, content, scheduledFor, failureReason)',
    },
    commentDrafts: { type: 'array', description: 'Comment drafts' },
    commentDraftId: { type: 'string', description: 'ID of the deleted comment draft' },
    comments: { type: 'array', description: 'Comments posted by the user' },
    like: { type: 'json', description: 'Like (postUrn, url, status, scheduledFor)' },
    connection: {
      type: 'json',
      description: 'Connection request (username, status, scheduledFor, skippedReason)',
    },
    connections: { type: 'array', description: 'Connection requests' },
    nextCursor: { type: 'string', description: 'Cursor for the next page' },
  },
}

export const TaplioBlockMeta = {
  tags: ['marketing', 'scheduling', 'automation'],
  url: 'https://taplio.com',
  templates: [
    {
      icon: TaplioIcon,
      title: 'Taplio blog to LinkedIn drafts',
      prompt:
        'Build a workflow that takes a new blog post URL, has an agent write three LinkedIn post variants in my voice, and saves each one as a Taplio post draft so I can review and schedule them in Taplio.',
      modules: ['agent', 'workflows'],
      category: 'marketing',
      tags: ['content', 'social'],
      featured: true,
    },
    {
      icon: TaplioIcon,
      title: 'Taplio weekly content calendar',
      prompt:
        'Create a scheduled workflow that reads next week’s LinkedIn topics from a Sim table, writes a post for each row with an agent, creates a Taplio post draft, and schedules it for the date and time in that row.',
      modules: ['scheduled', 'tables', 'agent', 'workflows'],
      category: 'marketing',
      tags: ['content', 'scheduling'],
    },
    {
      icon: TaplioIcon,
      title: 'Taplio inspiration digest',
      prompt:
        'Build a scheduled workflow that searches the Taplio inspiration library for my niche every Monday, has an agent pick the five strongest hooks and explain why they work, and posts the digest to Slack.',
      modules: ['scheduled', 'agent', 'workflows'],
      category: 'marketing',
      tags: ['research', 'content'],
      alsoIntegrations: ['slack'],
    },
    {
      icon: TaplioIcon,
      title: 'Taplio comment drafts for review',
      prompt:
        'Create a scheduled workflow that finds LinkedIn posts worth commenting on in a Taplio curated feed, has an agent draft a thoughtful comment for the best five, and saves them as Taplio comment drafts for me to review before anything is posted.',
      modules: ['scheduled', 'agent', 'workflows'],
      category: 'marketing',
      tags: ['engagement', 'social'],
    },
    {
      icon: TaplioIcon,
      title: 'Taplio reply to my commenters',
      prompt:
        'Build a workflow that finds comments on my latest LinkedIn posts that still deserve a reply, drafts a short personal reply to each with an agent, and saves the replies as Taplio comment drafts for review.',
      modules: ['agent', 'workflows'],
      category: 'marketing',
      tags: ['engagement', 'community'],
    },
    {
      icon: TaplioIcon,
      title: 'Taplio weekly analytics report',
      prompt:
        'Create a scheduled workflow that reads last week’s Taplio account analytics and post analytics every Monday, has an agent summarize impressions, follower growth, and the top three posts, and emails the report to me.',
      modules: ['scheduled', 'agent', 'workflows'],
      category: 'marketing',
      tags: ['reporting', 'analytics'],
      alsoIntegrations: ['gmail'],
    },
    {
      icon: TaplioIcon,
      title: 'Taplio post performance log',
      prompt:
        'Build a scheduled workflow that lists my published LinkedIn posts in Taplio each day and writes each post’s impressions, likes, comments, and reposts into a Sim table so I can track what performs over time.',
      modules: ['scheduled', 'tables', 'workflows'],
      category: 'marketing',
      tags: ['analytics', 'reporting'],
    },
  ],
  skills: [
    {
      name: 'draft-linkedin-posts-in-taplio',
      description:
        'Turn source material into LinkedIn post drafts in Taplio, ready for the user to review and schedule.',
      content:
        '# Draft LinkedIn Posts in Taplio\n\nWrite LinkedIn posts and leave them as drafts for human review.\n\n## Steps\n1. Read the source material the user gives (article, notes, transcript).\n2. Write one post per idea: a short first line, one idea, plain language, under 3,000 characters.\n3. Save each post with Create Post Draft. Attach an image or PDF with Attach Media only when the user supplied a public URL.\n4. Do not schedule or publish unless the user asked for it; return the draft IDs instead.\n\n## Output\nThe draft IDs and the first line of each draft.',
    },
    {
      name: 'schedule-linkedin-posts-with-taplio',
      description:
        'Schedule approved Taplio post drafts at the times the user chose, and move them back to drafts if plans change.',
      content:
        '# Schedule LinkedIn Posts with Taplio\n\nPut approved drafts in the Taplio queue.\n\n## Steps\n1. Get the draft IDs and publish times the user approved.\n2. Call Schedule Post for each draft with an ISO 8601 time that includes a timezone.\n3. To change plans, call Unschedule Post with the scheduled post ID; the post returns to drafts.\n4. Check the queue with List Posts filtered to scheduled.\n\n## Output\nEach post with its scheduled time.',
    },
    {
      name: 'find-linkedin-post-inspiration',
      description:
        'Search the Taplio inspiration library for high-performing LinkedIn posts on a topic and explain what makes them work.',
      content:
        '# Find LinkedIn Post Inspiration\n\nLearn from posts that already performed.\n\n## Steps\n1. Call Search Inspiration with the topic keywords, and a language code when the user writes in one language.\n2. Raise Minimum Likes to keep only proven posts.\n3. Compare the hooks, formats, and lengths of the top results.\n4. Suggest new angles for the user; never copy a post.\n\n## Output\nThe strongest examples with their links and the patterns they share.',
    },
    {
      name: 'prepare-linkedin-comments-for-review',
      description:
        'Find LinkedIn posts and comments worth engaging with and prepare comment drafts the user approves before Taplio posts them.',
      content:
        '# Prepare LinkedIn Comments for Review\n\nEngage on LinkedIn without posting anything unreviewed.\n\n## Steps\n1. Call Find Posts to Comment On (own posts, a curated feed, or For You), or Find Comments to Reply To for the user’s own posts.\n2. Pick the few where the user has something useful to add.\n3. Write a specific comment for each and save it with Create Comment Draft (set Reply To Comment for a reply).\n4. Only call Send Comment Draft after the user approves a draft; Cancel Queued Comment stops it before it goes out.\n\n## Output\nThe comment drafts with the post each one answers.',
    },
  ],
} as const satisfies BlockMeta
