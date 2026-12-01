import type { TaplioDraftResponse, TaplioUpdatePostDraftParams } from '@/tools/taplio/types'
import { TAPLIO_DRAFT_PROPERTIES } from '@/tools/taplio/types'
import {
  buildTaplioUrl,
  mapTaplioDraft,
  readTaplioData,
  requiredText,
  taplioAuthParams,
  taplioHeaders,
  taplioOAuth,
} from '@/tools/taplio/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const taplioUpdatePostDraftTool: ToolConfig<
  TaplioUpdatePostDraftParams,
  TaplioDraftResponse
> = {
  id: 'taplio_update_post_draft',
  name: 'Taplio Update Post Draft',
  description: 'Replace the text of a Taplio post draft.',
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
    content: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'New post text, up to 3,000 characters',
    },
  },
  request: {
    url: (params) =>
      buildTaplioUrl(`/posts/drafts/${safeUrlPathSegment(params.draftId, 'draftId')}`),
    method: 'PATCH',
    headers: (params) => taplioHeaders(params.accessToken, true),
    body: (params) => ({
      content: requiredText(params.content, 'Content'),
    }),
  },
  transformResponse: async (response) => {
    const { data } = await readTaplioData(response)
    return { success: true, output: { draft: mapTaplioDraft(data) } }
  },
  outputs: {
    draft: { type: 'json', description: 'Post draft', properties: TAPLIO_DRAFT_PROPERTIES },
  },
}
