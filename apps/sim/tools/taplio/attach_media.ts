import type { TaplioAttachMediaParams, TaplioDraftResponse } from '@/tools/taplio/types'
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
import { safeUrlPathSegment } from '@/tools/url-path'

export const taplioAttachMediaTool: ToolConfig<TaplioAttachMediaParams, TaplioDraftResponse> = {
  id: 'taplio_attach_media',
  name: 'Taplio Attach Media',
  description: 'Attach an image, video, GIF, or PDF from a public URL to a Taplio post draft.',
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
    mediaUrl: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Public URL of the image, video, GIF, or PDF',
    },
    documentTitle: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Title LinkedIn shows for a PDF (defaults to the file name)',
    },
  },
  request: {
    url: (params) =>
      buildTaplioUrl(`/posts/drafts/${safeUrlPathSegment(params.draftId, 'draftId')}/upload-url`),
    method: 'POST',
    headers: (params) => taplioHeaders(params.accessToken, true),
    body: (params) => ({
      url: requiredText(params.mediaUrl, 'Media URL'),
      ...(params.documentTitle?.trim() ? { document_title: params.documentTitle.trim() } : {}),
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
