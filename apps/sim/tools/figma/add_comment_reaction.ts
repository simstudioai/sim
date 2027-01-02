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

export const figmaAddCommentReactionTool: ToolConfig<
  FigmaCommentReactionParams,
  FigmaCommentReactionResponse
> = {
  id: 'figma_add_comment_reaction',
  name: 'Figma Add Comment Reaction',
  description: 'React to a comment in a Figma file with an emoji.',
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
      description: 'ID of the comment to react to',
    },
    emoji: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Emoji shortcode, such as :heart: or :+1::skin-tone-2:',
    },
  },
  request: {
    ...FIGMA_WRITE,
    url: (params) =>
      figmaUrl(
        `/v1/files/${safeUrlPathSegment(params.fileKey, 'fileKey')}/comments/${safeUrlPathSegment(params.commentId, 'commentId')}/reactions`
      ),
    method: 'POST',
    body: (params) => ({ emoji: params.emoji.trim() }),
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
    emoji: { type: 'string', description: 'Emoji that was added' },
  },
}
