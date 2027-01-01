import { toBooleanFromInput } from '@sim/utils/coerce'
import { toArray, toRecord } from '@sim/utils/object'
import { ErrorExtractorId } from '@/tools/error-extractors'
import { FIGMA_COMMENT_PROPERTIES, mapFigmaComment } from '@/tools/figma/outputs'
import type { FigmaListCommentsParams, FigmaListCommentsResponse } from '@/tools/figma/types'
import {
  FIGMA_AUTH_PARAMS,
  FIGMA_FILE_KEY_PARAM,
  FIGMA_OAUTH,
  FIGMA_READ,
  figmaUrl,
} from '@/tools/figma/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const figmaListCommentsTool: ToolConfig<FigmaListCommentsParams, FigmaListCommentsResponse> =
  {
    id: 'figma_list_comments',
    name: 'Figma List Comments',
    description: 'List the comments and replies on a Figma file, with their reactions.',
    version: '1.0.0',
    effect: 'read',
    oauth: FIGMA_OAUTH,
    errorExtractor: ErrorExtractorId.FIGMA_ERRORS,
    params: {
      ...FIGMA_AUTH_PARAMS,
      ...FIGMA_FILE_KEY_PARAM,
      asMarkdown: {
        type: 'boolean',
        required: false,
        visibility: 'user-or-llm',
        description: 'Return comment text as Markdown where it applies',
      },
    },
    request: {
      ...FIGMA_READ,
      url: (params) =>
        figmaUrl(`/v1/files/${safeUrlPathSegment(params.fileKey, 'fileKey')}/comments`, {
          as_md: toBooleanFromInput(params.asMarkdown),
        }),
    },
    transformResponse: async (response) => {
      const data = toRecord(await response.json())
      return {
        success: true,
        output: { comments: toArray(data.comments).map(mapFigmaComment) },
      }
    },
    outputs: {
      comments: {
        type: 'array',
        description: 'Comments and replies on the file',
        items: { type: 'object', properties: FIGMA_COMMENT_PROPERTIES },
      },
    },
  }
