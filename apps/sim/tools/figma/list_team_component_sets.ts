import { toArray, toRecord } from '@sim/utils/object'
import { ErrorExtractorId } from '@/tools/error-extractors'
import {
  FIGMA_CURSOR_OUTPUT,
  FIGMA_PUBLISHED_COMPONENT_PROPERTIES,
  mapFigmaCursor,
  mapFigmaPublishedComponent,
} from '@/tools/figma/outputs'
import type { FigmaListComponentSetsResponse, FigmaTeamLibraryParams } from '@/tools/figma/types'
import {
  FIGMA_AUTH_PARAMS,
  FIGMA_LIBRARY_PAGE_PARAMS,
  FIGMA_OAUTH,
  FIGMA_READ,
  FIGMA_TEAM_ID_PARAM,
  figmaLibraryPage,
  figmaUrl,
} from '@/tools/figma/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const figmaListTeamComponentSetsTool: ToolConfig<
  FigmaTeamLibraryParams,
  FigmaListComponentSetsResponse
> = {
  id: 'figma_list_team_component_sets',
  name: 'Figma List Team Component Sets',
  description:
    'List the component sets (components with variants) published to a Figma team library, one page at a time.',
  version: '1.0.0',
  effect: 'read',
  oauth: FIGMA_OAUTH,
  errorExtractor: ErrorExtractorId.FIGMA_ERRORS,
  params: {
    ...FIGMA_AUTH_PARAMS,
    ...FIGMA_TEAM_ID_PARAM,
    ...FIGMA_LIBRARY_PAGE_PARAMS,
  },
  request: {
    ...FIGMA_READ,
    url: (params) =>
      figmaUrl(
        `/v1/teams/${safeUrlPathSegment(params.teamId, 'teamId')}/component_sets`,
        figmaLibraryPage(params)
      ),
  },
  transformResponse: async (response) => {
    const meta = toRecord(toRecord(await response.json()).meta)
    return {
      success: true,
      output: {
        componentSets: toArray(meta.component_sets).map(mapFigmaPublishedComponent),
        cursor: mapFigmaCursor(meta.cursor),
      },
    }
  },
  outputs: {
    componentSets: {
      type: 'array',
      description: 'Published component sets',
      items: { type: 'object', properties: FIGMA_PUBLISHED_COMPONENT_PROPERTIES },
    },
    cursor: FIGMA_CURSOR_OUTPUT,
  },
}
