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

export const taplioGetCommentDraftTool: ToolConfig<
  TaplioCommentDraftIdParams,
  TaplioCommentDraftResponse
> = {
  id: 'taplio_get_comment_draft',
  name: 'Taplio Get Comment Draft',
  description:
    'Get a Taplio comment draft with its status (draft, pending, posted, failed, or cancelled).',
  version: '1.0.0',
  effect: 'read',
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
    method: 'GET',
    headers: (params) => taplioHeaders(params.accessToken),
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
