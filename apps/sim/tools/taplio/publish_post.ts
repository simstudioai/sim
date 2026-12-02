import type { TaplioDraftIdParams, TaplioPostResponse } from '@/tools/taplio/types'
import { TAPLIO_POST_PROPERTIES } from '@/tools/taplio/types'
import {
  buildTaplioUrl,
  mapTaplioPost,
  readTaplioData,
  taplioAuthParams,
  taplioHeaders,
  taplioOAuth,
} from '@/tools/taplio/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const taplioPublishPostTool: ToolConfig<TaplioDraftIdParams, TaplioPostResponse> = {
  id: 'taplio_publish_post',
  name: 'Taplio Publish Post Now',
  description:
    'Publish a Taplio post draft on LinkedIn right away. Taplio sends it within minutes.',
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
      buildTaplioUrl(`/posts/drafts/${safeUrlPathSegment(params.draftId, 'draftId')}/commit`),
    method: 'POST',
    headers: (params) => taplioHeaders(params.accessToken, true),
    body: () => ({}),
  },
  transformResponse: async (response) => {
    const { data } = await readTaplioData(response)
    return { success: true, output: { post: mapTaplioPost(data) } }
  },
  outputs: {
    post: { type: 'json', description: 'Post', properties: TAPLIO_POST_PROPERTIES },
  },
}
