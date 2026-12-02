import type { TaplioCommentDraftIdParams, TaplioCommentDraftResponse } from '@/tools/taplio/types'
import { TAPLIO_COMMENT_DRAFT_PROPERTIES } from '@/tools/taplio/types'
import {
  buildTaplioUrl,
  mapTaplioCommentDraft,
  readTaplioData,
  taplioAuthParams,
  taplioHeaders,
  taplioOAuth,
} from '@/tools/taplio/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const taplioSendCommentDraftTool: ToolConfig<
  TaplioCommentDraftIdParams,
  TaplioCommentDraftResponse
> = {
  id: 'taplio_send_comment_draft',
  name: 'Taplio Send Comment Draft',
  description:
    "Queue a comment draft for posting. Taplio posts it under the user's name minutes to hours later, and it can be cancelled until then.",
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
        `/comments/drafts/${safeUrlPathSegment(params.commentDraftId, 'commentDraftId')}/commit`
      ),
    method: 'POST',
    headers: (params) => taplioHeaders(params.accessToken, true),
    body: () => ({}),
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
