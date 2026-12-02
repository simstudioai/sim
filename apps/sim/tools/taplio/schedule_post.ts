import type { TaplioPostResponse, TaplioSchedulePostParams } from '@/tools/taplio/types'
import { TAPLIO_POST_PROPERTIES } from '@/tools/taplio/types'
import {
  buildTaplioUrl,
  mapTaplioPost,
  readTaplioData,
  requiredText,
  taplioAuthParams,
  taplioHeaders,
  taplioOAuth,
} from '@/tools/taplio/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const taplioSchedulePostTool: ToolConfig<TaplioSchedulePostParams, TaplioPostResponse> = {
  id: 'taplio_schedule_post',
  name: 'Taplio Schedule Post',
  description: 'Schedule a Taplio post draft. Taplio publishes it on LinkedIn at the chosen time.',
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
    scheduledFor: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'When to publish, in ISO 8601 (for example 2027-01-15T08:00:00Z)',
    },
  },
  request: {
    url: (params) =>
      buildTaplioUrl(`/posts/drafts/${safeUrlPathSegment(params.draftId, 'draftId')}/schedule`),
    method: 'POST',
    headers: (params) => taplioHeaders(params.accessToken, true),
    body: (params) => ({
      scheduled_for: requiredText(params.scheduledFor, 'Publish time'),
    }),
  },
  transformResponse: async (response) => {
    const { data } = await readTaplioData(response)
    return { success: true, output: { post: mapTaplioPost(data) } }
  },
  outputs: {
    post: { type: 'json', description: 'Post', properties: TAPLIO_POST_PROPERTIES },
  },
}
