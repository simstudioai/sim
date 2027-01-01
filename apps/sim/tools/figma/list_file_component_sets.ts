import { toArray, toRecord } from '@sim/utils/object'
import { ErrorExtractorId } from '@/tools/error-extractors'
import {
  FIGMA_PUBLISHED_COMPONENT_PROPERTIES,
  mapFigmaPublishedComponent,
} from '@/tools/figma/outputs'
import type { FigmaFileKeyParams, FigmaListFileComponentSetsResponse } from '@/tools/figma/types'
import { FIGMA_AUTH_PARAMS, FIGMA_OAUTH, FIGMA_READ, figmaUrl } from '@/tools/figma/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const figmaListFileComponentSetsTool: ToolConfig<
  FigmaFileKeyParams,
  FigmaListFileComponentSetsResponse
> = {
  id: 'figma_list_file_component_sets',
  name: 'Figma List File Component Sets',
  description: 'List the component sets published from a Figma library file.',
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
      figmaUrl(`/v1/files/${safeUrlPathSegment(params.fileKey, 'fileKey')}/component_sets`),
  },
  transformResponse: async (response) => {
    const meta = toRecord(toRecord(await response.json()).meta)
    return {
      success: true,
      output: { componentSets: toArray(meta.component_sets).map(mapFigmaPublishedComponent) },
    }
  },
  outputs: {
    componentSets: {
      type: 'array',
      description: 'Published component sets',
      items: { type: 'object', properties: FIGMA_PUBLISHED_COMPONENT_PROPERTIES },
    },
  },
}
