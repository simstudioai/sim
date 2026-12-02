import type {
  TaplioCommentDraftResponse,
  TaplioUpdateCommentDraftParams,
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
import { safeUrlPathSegment } from '@/tools/url-path'

export const taplioUpdateCommentDraftTool: ToolConfig<
  TaplioUpdateCommentDraftParams,
  TaplioCommentDraftResponse
> = {
  id: 'taplio_update_comment_draft',
  name: 'Taplio Update Comment Draft',
  description: 'Replace the text of a Taplio comment draft that has not been sent.',
  version: '1.0.0',
  effect: 'write',
  oauth: taplioOAuth,
  params: {
    ...taplioAuthParams,
    commentDraftId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Comment draft ID, as returned by Create Comment Draft',
    },
    content: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'New comment text, up to 1,250 characters',
    },
  },
  request: {
    url: (params) =>
      buildTaplioUrl(
        `/comments/drafts/${safeUrlPathSegment(params.commentDraftId, 'commentDraftId')}`
      ),
    method: 'PATCH',
    headers: (params) => taplioHeaders(params.accessToken, true),
    body: (params) => ({
      content: requiredText(params.content, 'Content'),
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
