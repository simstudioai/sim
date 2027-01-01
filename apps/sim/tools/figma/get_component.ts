import { toRecord } from '@sim/utils/object'
import { ErrorExtractorId } from '@/tools/error-extractors'
import {
  FIGMA_PUBLISHED_COMPONENT_PROPERTIES,
  mapFigmaPublishedComponent,
} from '@/tools/figma/outputs'
import type { FigmaComponentResponse, FigmaKeyParams } from '@/tools/figma/types'
import { FIGMA_AUTH_PARAMS, FIGMA_OAUTH, FIGMA_READ, figmaUrl } from '@/tools/figma/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const figmaGetComponentTool: ToolConfig<FigmaKeyParams, FigmaComponentResponse> = {
  id: 'figma_get_component',
  name: 'Figma Get Component',
  description: 'Read a published component by its key.',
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
      description: 'Component key, from a component list or the key field of a component in a file',
    },
  },
  request: {
    ...FIGMA_READ,
    url: (params) => figmaUrl(`/v1/components/${safeUrlPathSegment(params.key, 'key')}`),
  },
  transformResponse: async (response) => ({
    success: true,
    output: { component: mapFigmaPublishedComponent(toRecord(await response.json()).meta) },
  }),
  outputs: {
    component: {
      type: 'object',
      description: 'The component',
      properties: FIGMA_PUBLISHED_COMPONENT_PROPERTIES,
    },
  },
}
