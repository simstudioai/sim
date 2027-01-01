import { ErrorExtractorId } from '@/tools/error-extractors'
import { FIGMA_COMMENT_PROPERTIES, mapFigmaComment } from '@/tools/figma/outputs'
import type { FigmaAddCommentParams, FigmaCommentResponse } from '@/tools/figma/types'
import {
  FIGMA_AUTH_PARAMS,
  FIGMA_FILE_KEY_PARAM,
  FIGMA_OAUTH,
  FIGMA_WRITE,
  figmaUrl,
} from '@/tools/figma/utils'
import { readJsonObject } from '@/tools/shared/json-param'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const figmaAddCommentTool: ToolConfig<FigmaAddCommentParams, FigmaCommentResponse> = {
  id: 'figma_add_comment',
  name: 'Figma Add Comment',
  description:
    'Post a comment on a Figma file, or reply to a top-level comment. The comment is posted as the person whose token is connected.',
  version: '1.0.0',
  effect: 'write',
  oauth: FIGMA_OAUTH,
  errorExtractor: ErrorExtractorId.FIGMA_ERRORS,
  params: {
    ...FIGMA_AUTH_PARAMS,
    ...FIGMA_FILE_KEY_PARAM,
    message: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Text of the comment',
    },
    commentId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'ID of the top-level comment to reply to. Replies to replies are not allowed',
    },
    clientMeta: {
      type: 'json',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Where to pin the comment: canvas coordinates {"x": 100, "y": 200}, a frame offset {"node_id": "1:2", "node_offset": {"x": 10, "y": 20}}, or either with region_height, region_width and comment_pin_corner for a region. Defaults to the canvas',
    },
  },
  request: {
    ...FIGMA_WRITE,
    url: (params) =>
      figmaUrl(`/v1/files/${safeUrlPathSegment(params.fileKey, 'fileKey')}/comments`),
    method: 'POST',
    body: (params) => {
      const commentId = params.commentId?.trim()
      const meta = readJsonObject(params.clientMeta, 'clientMeta must be a JSON object')
      return {
        message: params.message,
        ...(commentId ? { comment_id: commentId } : {}),
        ...(meta ? { client_meta: meta } : {}),
      }
    },
  },
  transformResponse: async (response) => ({
    success: true,
    output: { comment: mapFigmaComment(await response.json()) },
  }),
  outputs: {
    comment: {
      type: 'object',
      description: 'The comment that was posted',
      properties: FIGMA_COMMENT_PROPERTIES,
    },
  },
}
