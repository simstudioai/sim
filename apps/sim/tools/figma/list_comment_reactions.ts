import { toArray, toRecord } from '@sim/utils/object'
import { ErrorExtractorId } from '@/tools/error-extractors'
import {
  FIGMA_PAGINATION_PROPERTIES,
  FIGMA_REACTION_PROPERTIES,
  mapFigmaPagination,
  mapFigmaReaction,
} from '@/tools/figma/outputs'
import type {
  FigmaListCommentReactionsParams,
  FigmaListCommentReactionsResponse,
} from '@/tools/figma/types'
import {
  FIGMA_AUTH_PARAMS,
  FIGMA_FILE_KEY_PARAM,
  FIGMA_OAUTH,
  FIGMA_READ,
  figmaUrl,
} from '@/tools/figma/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

/** The cursor to send: the value itself, or the `cursor` query of a nextPage/prevPage URL. */
function reactionsCursor(value: string | undefined): string | undefined {
  const text = value?.trim()
  if (!text) return undefined
  if (!/^https?:\/\//i.test(text)) return text
  try {
    return new URL(text).searchParams.get('cursor') ?? undefined
  } catch {
    return text
  }
}

export const figmaListCommentReactionsTool: ToolConfig<
  FigmaListCommentReactionsParams,
  FigmaListCommentReactionsResponse
> = {
  id: 'figma_list_comment_reactions',
  name: 'Figma List Comment Reactions',
  description: 'List the emoji reactions on a comment in a Figma file, one page at a time.',
  version: '1.0.0',
  effect: 'read',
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
    cursor: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Paging cursor from the previous response; the nextPage or prevPage URL also works',
    },
  },
  request: {
    ...FIGMA_READ,
    url: (params) =>
      figmaUrl(
        `/v1/files/${safeUrlPathSegment(params.fileKey, 'fileKey')}/comments/${safeUrlPathSegment(params.commentId, 'commentId')}/reactions`,
        { cursor: reactionsCursor(params.cursor) }
      ),
  },
  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: {
        reactions: toArray(data.reactions).map(mapFigmaReaction),
        ...mapFigmaPagination(data.pagination),
      },
    }
  },
  outputs: {
    reactions: {
      type: 'array',
      description: 'Reactions on the comment',
      items: { type: 'object', properties: FIGMA_REACTION_PROPERTIES },
    },
    ...FIGMA_PAGINATION_PROPERTIES,
  },
}
