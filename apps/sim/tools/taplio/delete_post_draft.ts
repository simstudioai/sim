import type { TaplioDeletePostDraftResponse, TaplioDraftIdParams } from '@/tools/taplio/types'
import { buildTaplioUrl, taplioAuthParams, taplioHeaders, taplioOAuth } from '@/tools/taplio/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const taplioDeletePostDraftTool: ToolConfig<
  TaplioDraftIdParams,
  TaplioDeletePostDraftResponse
> = {
  id: 'taplio_delete_post_draft',
  name: 'Taplio Delete Post Draft',
  description: 'Delete a Taplio post draft.',
  version: '1.0.0',
  effect: 'write',
  oauth: taplioOAuth,
  params: {
    ...taplioAuthParams,
    draftId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Post draft ID, as returned by Create Post Draft or List Post Drafts',
    },
  },
  request: {
    url: (params) =>
      buildTaplioUrl(`/posts/drafts/${safeUrlPathSegment(params.draftId, 'draftId')}`),
    method: 'DELETE',
    headers: (params) => taplioHeaders(params.accessToken),
  },
  transformResponse: async (_response, params) => {
    if (!params) throw new Error('Taplio delete post draft requires request context')
    return { success: true, output: { draftId: params.draftId.trim(), deleted: true } }
  },
  outputs: {
    draftId: { type: 'string', description: 'ID of the deleted draft' },
    deleted: { type: 'boolean', description: 'Whether the draft was deleted' },
  },
}
