import type { TaplioLikeResponse, TaplioPostUrnParams } from '@/tools/taplio/types'
import { TAPLIO_LIKE_PROPERTIES } from '@/tools/taplio/types'
import {
  buildTaplioUrl,
  mapTaplioLike,
  readTaplioData,
  taplioAuthParams,
  taplioHeaders,
  taplioOAuth,
} from '@/tools/taplio/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const taplioGetLikeTool: ToolConfig<TaplioPostUrnParams, TaplioLikeResponse> = {
  id: 'taplio_get_like',
  name: 'Taplio Get Like',
  description: 'Get a like queued through Taplio with its status.',
  version: '1.0.0',
  effect: 'read',
  oauth: taplioOAuth,
  params: {
    ...taplioAuthParams,
    postUrn: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Post urn returned by Like Post',
    },
  },
  request: {
    url: (params) => buildTaplioUrl(`/likes/${safeUrlPathSegment(params.postUrn, 'postUrn')}`),
    method: 'GET',
    headers: (params) => taplioHeaders(params.accessToken),
  },
  transformResponse: async (response) => {
    const { data } = await readTaplioData(response)
    return { success: true, output: { like: mapTaplioLike(data) } }
  },
  outputs: {
    like: { type: 'json', description: 'Like', properties: TAPLIO_LIKE_PROPERTIES },
  },
}
