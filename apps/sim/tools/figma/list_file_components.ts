import { toArray, toRecord } from '@sim/utils/object'
import { ErrorExtractorId } from '@/tools/error-extractors'
import {
  FIGMA_PUBLISHED_COMPONENT_PROPERTIES,
  mapFigmaPublishedComponent,
} from '@/tools/figma/outputs'
import type { FigmaFileKeyParams, FigmaListFileComponentsResponse } from '@/tools/figma/types'
import { FIGMA_AUTH_PARAMS, FIGMA_OAUTH, FIGMA_READ, figmaUrl } from '@/tools/figma/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const figmaListFileComponentsTool: ToolConfig<
  FigmaFileKeyParams,
  FigmaListFileComponentsResponse
> = {
  id: 'figma_list_file_components',
  name: 'Figma List File Components',
  description: 'List the components published from a Figma library file.',
  version: '1.0.0',
  effect: 'read',
  oauth: FIGMA_OAUTH,
  errorExtractor: ErrorExtractorId.FIGMA_ERRORS,
  params: {
    ...FIGMA_AUTH_PARAMS,
    fileKey: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description:
        'Key of the library file, the part after /file/ or /design/ in its URL. Must be a main file, not a branch',
    },
  },
  request: {
    ...FIGMA_READ,
    url: (params) =>
      figmaUrl(`/v1/files/${safeUrlPathSegment(params.fileKey, 'fileKey')}/components`),
  },
  transformResponse: async (response) => {
    const meta = toRecord(toRecord(await response.json()).meta)
    return {
      success: true,
      output: { components: toArray(meta.components).map(mapFigmaPublishedComponent) },
    }
  },
  outputs: {
    components: {
      type: 'array',
      description: 'Published components',
      items: { type: 'object', properties: FIGMA_PUBLISHED_COMPONENT_PROPERTIES },
    },
  },
}
