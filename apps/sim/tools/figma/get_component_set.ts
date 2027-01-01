import { toRecord } from '@sim/utils/object'
import { ErrorExtractorId } from '@/tools/error-extractors'
import {
  FIGMA_PUBLISHED_COMPONENT_PROPERTIES,
  mapFigmaPublishedComponent,
} from '@/tools/figma/outputs'
import type { FigmaComponentSetResponse, FigmaKeyParams } from '@/tools/figma/types'
import { FIGMA_AUTH_PARAMS, FIGMA_OAUTH, FIGMA_READ, figmaUrl } from '@/tools/figma/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const figmaGetComponentSetTool: ToolConfig<FigmaKeyParams, FigmaComponentSetResponse> = {
  id: 'figma_get_component_set',
  name: 'Figma Get Component Set',
  description: 'Read a published component set by its key.',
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
      description: 'Component set key, from a component set list',
    },
  },
  request: {
    ...FIGMA_READ,
    url: (params) => figmaUrl(`/v1/component_sets/${safeUrlPathSegment(params.key, 'key')}`),
  },
  transformResponse: async (response) => ({
    success: true,
    output: { componentSet: mapFigmaPublishedComponent(toRecord(await response.json()).meta) },
  }),
  outputs: {
    componentSet: {
      type: 'object',
      description: 'The component set',
      properties: FIGMA_PUBLISHED_COMPONENT_PROPERTIES,
    },
  },
}
