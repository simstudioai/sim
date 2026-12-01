import type {
  TaplioCommentDraftIdParams,
  TaplioDeleteCommentDraftResponse,
} from '@/tools/taplio/types'
import { buildTaplioUrl, taplioAuthParams, taplioHeaders, taplioOAuth } from '@/tools/taplio/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const taplioDeleteCommentDraftTool: ToolConfig<
  TaplioCommentDraftIdParams,
  TaplioDeleteCommentDraftResponse
> = {
  id: 'taplio_delete_comment_draft',
  name: 'Taplio Delete Comment Draft',
  description: 'Discard a Taplio comment draft that has not been sent.',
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
  },
  request: {
    url: (params) =>
      buildTaplioUrl(
        `/comments/drafts/${safeUrlPathSegment(params.commentDraftId, 'commentDraftId')}`
      ),
    method: 'DELETE',
    headers: (params) => taplioHeaders(params.accessToken),
  },
  transformResponse: async (_response, params) => {
    if (!params) throw new Error('Taplio delete comment draft requires request context')
    return {
      success: true,
      output: { commentDraftId: params.commentDraftId.trim(), deleted: true },
    }
  },
  outputs: {
    commentDraftId: { type: 'string', description: 'ID of the deleted draft' },
    deleted: { type: 'boolean', description: 'Whether the draft was deleted' },
  },
}
