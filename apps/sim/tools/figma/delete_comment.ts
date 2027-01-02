import { ErrorExtractorId } from '@/tools/error-extractors'
import type { FigmaCommentIdParams, FigmaDeleteCommentResponse } from '@/tools/figma/types'
import {
  FIGMA_AUTH_PARAMS,
  FIGMA_FILE_KEY_PARAM,
  FIGMA_OAUTH,
  FIGMA_WRITE,
  figmaUrl,
} from '@/tools/figma/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const figmaDeleteCommentTool: ToolConfig<FigmaCommentIdParams, FigmaDeleteCommentResponse> =
  {
    id: 'figma_delete_comment',
    name: 'Figma Delete Comment',
    description:
      'Delete a comment from a Figma file. Only the person who wrote the comment can delete it.',
    version: '1.0.0',
    effect: 'write',
    oauth: FIGMA_OAUTH,
    errorExtractor: ErrorExtractorId.FIGMA_ERRORS,
    params: {
      ...FIGMA_AUTH_PARAMS,
      ...FIGMA_FILE_KEY_PARAM,
      commentId: {
        type: 'string',
        required: true,
        visibility: 'user-or-llm',
        description: 'ID of the comment to delete',
      },
    },
    request: {
      ...FIGMA_WRITE,
      url: (params) =>
        figmaUrl(
          `/v1/files/${safeUrlPathSegment(params.fileKey, 'fileKey')}/comments/${safeUrlPathSegment(params.commentId, 'commentId')}`
        ),
      method: 'DELETE',
    },
    transformResponse: async (_response, params) => ({
      success: true,
      output: { commentId: String(params?.commentId ?? '').trim(), deleted: true },
    }),
    outputs: {
      commentId: { type: 'string', description: 'ID of the deleted comment' },
      deleted: { type: 'boolean', description: 'Whether the comment was deleted' },
    },
  }
