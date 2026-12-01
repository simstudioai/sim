import type { TaplioDraftResponse, TaplioPostDraftContentParams } from '@/tools/taplio/types'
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

export const taplioCreatePostDraftTool: ToolConfig<
  TaplioPostDraftContentParams,
  TaplioDraftResponse
> = {
  id: 'taplio_create_post_draft',
  name: 'Taplio Create Post Draft',
  description:
    'Create a LinkedIn post draft in Taplio. Nothing is published until the draft is scheduled or published.',
  version: '1.0.0',
  effect: 'write',
  oauth: taplioOAuth,
  params: {
    ...taplioAuthParams,
    content: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Post text, up to 3,000 characters',
    },
  },
  request: {
    url: () => buildTaplioUrl('/posts/drafts'),
    method: 'POST',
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
