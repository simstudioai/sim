import type { TaplioPostIdParams, TaplioPostResponse } from '@/tools/taplio/types'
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

export const taplioGetPostTool: ToolConfig<TaplioPostIdParams, TaplioPostResponse> = {
  id: 'taplio_get_post',
  name: 'Taplio Get Post',
  description: 'Get a scheduled or published Taplio post. Use Get Post Analytics for its metrics.',
  version: '1.0.0',
  effect: 'read',
  oauth: taplioOAuth,
  params: {
    ...taplioAuthParams,
    postId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'ID of a scheduled post, or the urn of a published post',
    },
  },
  request: {
    url: (params) => buildTaplioUrl(`/posts/${safeUrlPathSegment(params.postId, 'postId')}`),
    method: 'GET',
    headers: (params) => taplioHeaders(params.accessToken),
  },
  transformResponse: async (response) => {
    const { data } = await readTaplioData(response)
    return { success: true, output: { post: mapTaplioPost(data) } }
  },
  outputs: {
    post: { type: 'json', description: 'Post', properties: TAPLIO_POST_PROPERTIES },
  },
}
