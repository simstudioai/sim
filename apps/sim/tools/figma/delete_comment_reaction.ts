import { ErrorExtractorId } from '@/tools/error-extractors'
import type { FigmaCommentReactionParams, FigmaCommentReactionResponse } from '@/tools/figma/types'
import {
  FIGMA_AUTH_PARAMS,
  FIGMA_FILE_KEY_PARAM,
  FIGMA_OAUTH,
  FIGMA_WRITE,
  figmaUrl,
} from '@/tools/figma/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const figmaDeleteCommentReactionTool: ToolConfig<
  FigmaCommentReactionParams,
  FigmaCommentReactionResponse
> = {
  id: 'figma_delete_comment_reaction',
  name: 'Figma Delete Comment Reaction',
  description:
    'Remove an emoji reaction from a comment in a Figma file. Only the person who reacted can remove it.',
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
      description: 'ID of the comment',
    },
    emoji: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Emoji shortcode of the reaction to remove, such as :heart:',
    },
  },
  request: {
    ...FIGMA_WRITE,
    url: (params) =>
      figmaUrl(
        `/v1/files/${safeUrlPathSegment(params.fileKey, 'fileKey')}/comments/${safeUrlPathSegment(params.commentId, 'commentId')}/reactions`,
        { emoji: params.emoji.trim() }
      ),
    method: 'DELETE',
  },
  transformResponse: async (_response, params) => ({
    success: true,
    output: {
      commentId: String(params?.commentId ?? '').trim(),
      emoji: String(params?.emoji ?? '').trim(),
    },
  }),
  outputs: {
    commentId: { type: 'string', description: 'ID of the comment' },
    emoji: { type: 'string', description: 'Emoji that was removed' },
  },
}
