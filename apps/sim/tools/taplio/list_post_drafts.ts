import { toArray } from '@sim/utils/object'
import type { TaplioListPostDraftsParams, TaplioListPostDraftsResponse } from '@/tools/taplio/types'
import { TAPLIO_DRAFT_PROPERTIES } from '@/tools/taplio/types'
import {
  buildTaplioUrl,
  mapTaplioDraft,
  readTaplioData,
  TAPLIO_NEXT_CURSOR_OUTPUT,
  taplioAuthParams,
  taplioHeaders,
  taplioOAuth,
  taplioPageParams,
} from '@/tools/taplio/utils'
import type { ToolConfig } from '@/tools/types'

export const taplioListPostDraftsTool: ToolConfig<
  TaplioListPostDraftsParams,
  TaplioListPostDraftsResponse
> = {
  id: 'taplio_list_post_drafts',
  name: 'Taplio List Post Drafts',
  description: 'List the Taplio post drafts that are not scheduled yet, newest first.',
  version: '1.0.0',
  effect: 'read',
  oauth: taplioOAuth,
  params: {
    ...taplioAuthParams,
    ...taplioPageParams,
  },
  request: {
    url: (params) =>
      buildTaplioUrl('/posts/drafts', {
        limit: params.limit,
        cursor: params.cursor,
      }),
    method: 'GET',
    headers: (params) => taplioHeaders(params.accessToken),
  },
  transformResponse: async (response) => {
    const { data, nextCursor } = await readTaplioData(response)
    return {
      success: true,
      output: { drafts: toArray(data).map(mapTaplioDraft), nextCursor },
    }
  },
  outputs: {
    drafts: {
      type: 'array',
      description: 'Post drafts, newest first',
      items: { type: 'object', properties: TAPLIO_DRAFT_PROPERTIES },
    },
    nextCursor: TAPLIO_NEXT_CURSOR_OUTPUT,
  },
}
