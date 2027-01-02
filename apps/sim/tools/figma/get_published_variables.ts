import { toRecord } from '@sim/utils/object'
import { ErrorExtractorId } from '@/tools/error-extractors'
import { figmaMapValues } from '@/tools/figma/outputs'
import type { FigmaFileKeyParams, FigmaVariablesResponse } from '@/tools/figma/types'
import { FIGMA_AUTH_PARAMS, FIGMA_OAUTH, FIGMA_READ, figmaUrl } from '@/tools/figma/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const figmaGetPublishedVariablesTool: ToolConfig<
  FigmaFileKeyParams,
  FigmaVariablesResponse
> = {
  id: 'figma_get_published_variables',
  name: 'Figma Get Published Variables',
  description:
    'List the variables and variable collections a Figma library file publishes. Modes and values are left out; use Get Local Variables for those. Enterprise plans only.',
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
      figmaUrl(`/v1/files/${safeUrlPathSegment(params.fileKey, 'fileKey')}/variables/published`),
  },
  transformResponse: async (response) => {
    const meta = toRecord(toRecord(await response.json()).meta)
    return {
      success: true,
      output: {
        variables: figmaMapValues(meta.variables),
        variableCollections: figmaMapValues(meta.variableCollections),
      },
    }
  },
  outputs: {
    variables: {
      type: 'array',
      description:
        'Published variables (id, subscribed_id, name, key, variableCollectionId, resolvedDataType, updatedAt)',
      items: { type: 'json' },
    },
    variableCollections: {
      type: 'array',
      description: 'Published variable collections (id, subscribed_id, name, key, updatedAt)',
      items: { type: 'json' },
    },
  },
}
