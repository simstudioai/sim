import { toRecord } from '@sim/utils/object'
import { ErrorExtractorId } from '@/tools/error-extractors'
import { FIGMA_PUBLISHED_STYLE_PROPERTIES, mapFigmaPublishedStyle } from '@/tools/figma/outputs'
import type { FigmaKeyParams, FigmaStyleResponse } from '@/tools/figma/types'
import { FIGMA_AUTH_PARAMS, FIGMA_OAUTH, FIGMA_READ, figmaUrl } from '@/tools/figma/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const figmaGetStyleTool: ToolConfig<FigmaKeyParams, FigmaStyleResponse> = {
  id: 'figma_get_style',
  name: 'Figma Get Style',
  description: 'Read a published style by its key.',
  version: '1.0.0',
  effect: 'read',
  oauth: FIGMA_OAUTH,
  errorExtractor: ErrorExtractorId.FIGMA_ERRORS,
  params: {
    ...FIGMA_AUTH_PARAMS,
    key: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Style key, from a style list or the key field of a style in a file',
    },
  },
  request: {
    ...FIGMA_READ,
    url: (params) => figmaUrl(`/v1/styles/${safeUrlPathSegment(params.key, 'key')}`),
  },
  transformResponse: async (response) => ({
    success: true,
    output: { style: mapFigmaPublishedStyle(toRecord(await response.json()).meta) },
  }),
  outputs: {
    style: {
      type: 'object',
      description: 'The style',
      properties: FIGMA_PUBLISHED_STYLE_PROPERTIES,
    },
  },
}
