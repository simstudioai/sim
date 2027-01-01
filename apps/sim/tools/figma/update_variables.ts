import { toRecord } from '@sim/utils/object'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { FigmaUpdateVariablesParams, FigmaUpdateVariablesResponse } from '@/tools/figma/types'
import {
  FIGMA_AUTH_PARAMS,
  FIGMA_FILE_KEY_PARAM,
  FIGMA_OAUTH,
  FIGMA_WRITE,
  figmaJsonArray,
  figmaUrl,
} from '@/tools/figma/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

const CHANGE_LISTS = [
  'variableCollections',
  'variableModes',
  'variables',
  'variableModeValues',
] as const

/** The request body: whichever of the four change lists were given, at least one. */
function variableChanges(params: FigmaUpdateVariablesParams): Record<string, unknown[]> {
  const body: Record<string, unknown[]> = {}
  for (const name of CHANGE_LISTS) {
    const list = figmaJsonArray(params[name], name)
    if (list && list.length > 0) body[name] = list
  }
  if (Object.keys(body).length === 0) {
    throw new Error(
      'Give at least one of variableCollections, variableModes, variables or variableModeValues'
    )
  }
  return body
}

export const figmaUpdateVariablesTool: ToolConfig<
  FigmaUpdateVariablesParams,
  FigmaUpdateVariablesResponse
> = {
  id: 'figma_update_variables',
  name: 'Figma Update Variables',
  description:
    'Create, update and delete variable collections, modes and variables in a Figma file, and set variable values per mode, all in one atomic change. Enterprise plans only: needs a full member of an Enterprise org with edit access to the file.',
  version: '1.0.0',
  effect: 'write',
  oauth: FIGMA_OAUTH,
  errorExtractor: ErrorExtractorId.FIGMA_ERRORS,
  params: {
    ...FIGMA_AUTH_PARAMS,
    ...FIGMA_FILE_KEY_PARAM,
    variableCollections: {
      type: 'json',
      required: false,
      visibility: 'user-or-llm',
      description:
        'JSON array of collection changes. Each has action (CREATE, UPDATE or DELETE) and id; creating takes name and may take a temporary id and initialModeId, such as [{"action": "CREATE", "id": "tmp_collection", "name": "Colors", "initialModeId": "tmp_light"}]',
    },
    variableModes: {
      type: 'json',
      required: false,
      visibility: 'user-or-llm',
      description:
        'JSON array of mode changes. Each has action and id; creating takes name and variableCollectionId, updating takes variableCollectionId, such as [{"action": "CREATE", "id": "tmp_dark", "name": "Dark", "variableCollectionId": "tmp_collection"}]. A collection holds at most 40 modes',
    },
    variables: {
      type: 'json',
      required: false,
      visibility: 'user-or-llm',
      description:
        'JSON array of variable changes. Each has action and id; creating takes name, variableCollectionId and resolvedType (BOOLEAN, FLOAT, STRING or COLOR), and may take description, hiddenFromPublishing, scopes and codeSyntax',
    },
    variableModeValues: {
      type: 'json',
      required: false,
      visibility: 'user-or-llm',
      description:
        'JSON array of values to set, each {"variableId", "modeId", "value"}. A color value is {"r", "g", "b", "a"} from 0 to 1; an alias is {"type": "VARIABLE_ALIAS", "id": "<variable id>"}',
    },
  },
  request: {
    ...FIGMA_WRITE,
    url: (params) =>
      figmaUrl(`/v1/files/${safeUrlPathSegment(params.fileKey, 'fileKey')}/variables`),
    method: 'POST',
    body: (params) => variableChanges(params),
  },
  transformResponse: async (response) => {
    const meta = toRecord(toRecord(await response.json()).meta)
    return {
      success: true,
      output: { tempIdToRealId: toRecord(meta.tempIdToRealId) },
    }
  },
  outputs: {
    tempIdToRealId: {
      type: 'json',
      description: 'The real ID of each object created, keyed by the temporary ID it was given',
    },
  },
}
