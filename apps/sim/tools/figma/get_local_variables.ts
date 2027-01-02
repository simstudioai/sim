import { toRecord } from '@sim/utils/object'
import { ErrorExtractorId } from '@/tools/error-extractors'
import { figmaMapValues } from '@/tools/figma/outputs'
import type { FigmaFileKeyParams, FigmaVariablesResponse } from '@/tools/figma/types'
import {
  FIGMA_AUTH_PARAMS,
  FIGMA_FILE_KEY_PARAM,
  FIGMA_OAUTH,
  FIGMA_READ,
  figmaUrl,
} from '@/tools/figma/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const figmaGetLocalVariablesTool: ToolConfig<FigmaFileKeyParams, FigmaVariablesResponse> = {
  id: 'figma_get_local_variables',
  name: 'Figma Get Local Variables',
  description:
    'List the variables and variable collections created in a Figma file, with their values in every mode, plus remote variables the file uses. Enterprise plans only (full members of an Enterprise org).',
  version: '1.0.0',
  effect: 'read',
  oauth: FIGMA_OAUTH,
  errorExtractor: ErrorExtractorId.FIGMA_ERRORS,
  params: {
    ...FIGMA_AUTH_PARAMS,
    ...FIGMA_FILE_KEY_PARAM,
  },
  request: {
    ...FIGMA_READ,
    url: (params) =>
      figmaUrl(`/v1/files/${safeUrlPathSegment(params.fileKey, 'fileKey')}/variables/local`),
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
        'Variables (id, name, key, variableCollectionId, resolvedType, valuesByMode, remote, description, hiddenFromPublishing, scopes, codeSyntax, deletedButReferenced)',
      items: { type: 'json' },
    },
    variableCollections: {
      type: 'array',
      description:
        'Variable collections (id, name, key, modes, defaultModeId, remote, hiddenFromPublishing, variableIds, and isExtension, parentVariableCollectionId, rootVariableCollectionId, variableOverrides for extended collections)',
      items: { type: 'json' },
    },
  },
}
