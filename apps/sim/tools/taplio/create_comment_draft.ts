import type {
  TaplioCommentDraftResponse,
  TaplioCreateCommentDraftParams,
} from '@/tools/taplio/types'
import { TAPLIO_COMMENT_DRAFT_PROPERTIES } from '@/tools/taplio/types'
import {
  buildTaplioUrl,
  mapTaplioCommentDraft,
  readTaplioData,
  requiredText,
  taplioAuthParams,
  taplioHeaders,
  taplioOAuth,
} from '@/tools/taplio/utils'
import type { ToolConfig } from '@/tools/types'

export const taplioCreateCommentDraftTool: ToolConfig<
  TaplioCreateCommentDraftParams,
  TaplioCommentDraftResponse
> = {
  id: 'taplio_create_comment_draft',
  name: 'Taplio Create Comment Draft',
  description:
    'Draft a comment on a LinkedIn post, or a reply to a comment. Nothing is posted until the draft is sent.',
  version: '1.0.0',
  effect: 'write',
  oauth: taplioOAuth,
  params: {
    ...taplioAuthParams,
    postUrn: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'LinkedIn post urn or URL, such as urn:li:activity:7361375991576829952',
    },
    content: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Comment text, up to 1,250 characters',
    },
    replyToCommentId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Comment urn to reply to (leave empty to comment on the post)',
    },
  },
  request: {
    url: () => buildTaplioUrl('/comments/drafts'),
    method: 'POST',
    headers: (params) => taplioHeaders(params.accessToken, true),
    body: (params) => ({
      post_urn: requiredText(params.postUrn, 'Post urn'),
      content: requiredText(params.content, 'Content'),
      ...(params.replyToCommentId?.trim() ? { comment_id: params.replyToCommentId.trim() } : {}),
    }),
  },
  transformResponse: async (response) => {
    const { data } = await readTaplioData(response)
    return { success: true, output: { commentDraft: mapTaplioCommentDraft(data) } }
  },
  outputs: {
    commentDraft: {
      type: 'json',
      description: 'Comment draft',
      properties: TAPLIO_COMMENT_DRAFT_PROPERTIES,
    },
  },
}
