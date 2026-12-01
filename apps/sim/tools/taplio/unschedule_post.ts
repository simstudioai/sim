import type { TaplioDraftResponse, TaplioPostIdParams } from '@/tools/taplio/types'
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

export const taplioUnschedulePostTool: ToolConfig<TaplioPostIdParams, TaplioDraftResponse> = {
  id: 'taplio_unschedule_post',
  name: 'Taplio Unschedule Post',
  description: 'Take a scheduled post out of the Taplio queue and turn it back into a draft.',
  version: '1.0.0',
  effect: 'write',
  oauth: taplioOAuth,
  params: {
    ...taplioAuthParams,
    postId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'ID of the scheduled post, as returned by Schedule Post or List Posts',
    },
  },
  request: {
    url: (params) =>
      buildTaplioUrl(`/posts/drafts/${safeUrlPathSegment(params.postId, 'postId')}/unschedule`),
    method: 'POST',
    headers: (params) => taplioHeaders(params.accessToken, true),
    body: () => ({}),
  },
  transformResponse: async (response) => {
    const { data } = await readTaplioData(response)
    return { success: true, output: { draft: mapTaplioDraft(data) } }
  },
  outputs: {
    draft: { type: 'json', description: 'Post draft', properties: TAPLIO_DRAFT_PROPERTIES },
  },
}
