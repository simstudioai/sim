import { toStringOrNull } from '@sim/utils/coerce'
import { toArray, toRecord } from '@sim/utils/object'
import { ErrorExtractorId } from '@/tools/error-extractors'
import { FIGMA_FOLDER_PROPERTIES, mapFigmaFolder } from '@/tools/figma/outputs'
import type { FigmaListFoldersResponse, FigmaTeamParams } from '@/tools/figma/types'
import {
  FIGMA_AUTH_PARAMS,
  FIGMA_OAUTH,
  FIGMA_READ,
  FIGMA_TEAM_ID_PARAM,
  figmaUrl,
} from '@/tools/figma/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const figmaListTeamFoldersTool: ToolConfig<FigmaTeamParams, FigmaListFoldersResponse> = {
  id: 'figma_list_team_folders',
  name: 'Figma List Team Folders',
  description:
    'List the top-level folders (formerly projects) in a Figma team that the token can see.',
  version: '1.0.0',
  effect: 'read',
  oauth: FIGMA_OAUTH,
  errorExtractor: ErrorExtractorId.FIGMA_ERRORS,
  params: {
    ...FIGMA_AUTH_PARAMS,
    ...FIGMA_TEAM_ID_PARAM,
  },
  request: {
    ...FIGMA_READ,
    url: (params) => figmaUrl(`/v2/teams/${safeUrlPathSegment(params.teamId, 'teamId')}/folders`),
  },
  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: {
        name: toStringOrNull(data.name),
        folders: toArray(data.folders).map(mapFigmaFolder),
      },
    }
  },
  outputs: {
    name: { type: 'string', description: 'Team name' },
    folders: {
      type: 'array',
      description: 'Top-level folders in the team',
      items: { type: 'object', properties: FIGMA_FOLDER_PROPERTIES },
    },
  },
}
