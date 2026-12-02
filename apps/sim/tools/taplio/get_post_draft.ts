import type { TaplioDraftIdParams, TaplioDraftResponse } from '@/tools/taplio/types'
import { TAPLIO_DRAFT_PROPERTIES } from '@/tools/taplio/types'
import {
  buildTaplioUrl,
  mapTaplioDraft,
  readTaplioData,
  taplioAuthParams,
  taplioHeaders,
  taplioOAuth,
} from '@/tools/taplio/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const taplioGetPostDraftTool: ToolConfig<TaplioDraftIdParams, TaplioDraftResponse> = {
  id: 'taplio_get_post_draft',
  name: 'Taplio Get Post Draft',
  description: 'Get a Taplio post draft by its ID.',
  version: '1.0.0',
  effect: 'read',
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
    method: 'GET',
    headers: (params) => taplioHeaders(params.accessToken),
  },
  transformResponse: async (response) => {
    const { data } = await readTaplioData(response)
    return { success: true, output: { draft: mapTaplioDraft(data) } }
  },
  outputs: {
    draft: { type: 'json', description: 'Post draft', properties: TAPLIO_DRAFT_PROPERTIES },
  },
}
