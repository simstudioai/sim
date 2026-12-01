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

export const taplioCancelLikeTool: ToolConfig<TaplioPostUrnParams, TaplioLikeResponse> = {
  id: 'taplio_cancel_like',
  name: 'Taplio Cancel Queued Like',
  description: 'Cancel a like that Taplio has queued but not sent yet.',
  version: '1.0.0',
  effect: 'write',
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
    url: (params) =>
      buildTaplioUrl(`/likes/${safeUrlPathSegment(params.postUrn, 'postUrn')}/cancel`),
    method: 'POST',
    headers: (params) => taplioHeaders(params.accessToken, true),
    body: () => ({}),
  },
  transformResponse: async (response) => {
    const { data } = await readTaplioData(response)
    return { success: true, output: { like: mapTaplioLike(data) } }
  },
  outputs: {
    like: { type: 'json', description: 'Like', properties: TAPLIO_LIKE_PROPERTIES },
  },
}
