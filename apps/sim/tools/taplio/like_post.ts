import type { TaplioLikeResponse, TaplioPostUrnParams } from '@/tools/taplio/types'
import { TAPLIO_LIKE_PROPERTIES } from '@/tools/taplio/types'
import {
  buildTaplioUrl,
  mapTaplioLike,
  readTaplioData,
  requiredText,
  taplioAuthParams,
  taplioHeaders,
  taplioOAuth,
} from '@/tools/taplio/utils'
import type { ToolConfig } from '@/tools/types'

export const taplioLikePostTool: ToolConfig<TaplioPostUrnParams, TaplioLikeResponse> = {
  id: 'taplio_like_post',
  name: 'Taplio Like Post',
  description:
    'Queue a like on a LinkedIn post or comment. Taplio sends it shortly after, and it can be cancelled until then.',
  version: '1.0.0',
  effect: 'write',
  oauth: taplioOAuth,
  params: {
    ...taplioAuthParams,
    postUrn: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'LinkedIn post or comment URL or urn',
    },
  },
  request: {
    url: () => buildTaplioUrl('/likes'),
    method: 'POST',
    headers: (params) => taplioHeaders(params.accessToken, true),
    body: (params) => ({
      post_urn: requiredText(params.postUrn, 'Post urn'),
    }),
  },
  transformResponse: async (response) => {
    const { data } = await readTaplioData(response)
    return { success: true, output: { like: mapTaplioLike(data) } }
  },
  outputs: {
    like: { type: 'json', description: 'Like', properties: TAPLIO_LIKE_PROPERTIES },
  },
}
