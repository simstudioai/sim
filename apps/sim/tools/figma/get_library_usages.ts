import { toStringOrNull } from '@sim/utils/coerce'
import { toArray, toRecord } from '@sim/utils/object'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { FigmaLibraryAnalyticsResponse, FigmaLibraryUsagesParams } from '@/tools/figma/types'
import {
  FIGMA_AUTH_PARAMS,
  FIGMA_OAUTH,
  FIGMA_READ,
  figmaLibraryAssetType,
  figmaLibraryGroupBy,
  figmaUrl,
} from '@/tools/figma/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const figmaGetLibraryUsagesTool: ToolConfig<
  FigmaLibraryUsagesParams,
  FigmaLibraryAnalyticsResponse
> = {
  id: 'figma_get_library_usages',
  name: 'Figma Get Library Usages',
  description:
    'How widely the components, styles or variables of a Figma library are used across your organization, by asset or by file. Enterprise plans only.',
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
      description: 'Key of the library file, the part after /file/ or /design/ in its URL',
    },
    assetType: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Which assets to report on: component, style or variable',
    },
    groupBy: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Break the data down by asset or by file',
    },
    cursor: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Cursor from the previous page',
    },
  },
  request: {
    ...FIGMA_READ,
    url: (params) => {
      const assetType = figmaLibraryAssetType(params.assetType)
      return figmaUrl(
        `/v1/analytics/libraries/${safeUrlPathSegment(params.fileKey, 'fileKey')}/${assetType}/usages`,
        {
          group_by: figmaLibraryGroupBy(params.groupBy, assetType, 'file'),
          cursor: params.cursor?.trim(),
        }
      )
    },
  },
  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: {
        rows: toArray(data.rows).map((row) => toRecord(row)),
        hasNextPage: data.next_page === true,
        nextCursor: toStringOrNull(data.cursor),
      },
    }
  },
  outputs: {
    rows: {
      type: 'array',
      description:
        'One row per asset or file. By asset: usages, teams_using and files_using, plus component_key, component_name, component_set_key, component_set_name (components), style_key, style_name, style_type (styles), or variable_key, variable_name, variable_type, collection_key, collection_name (variables). By file: file_name, team_name, workspace_name and usages',
      items: { type: 'json' },
    },
    hasNextPage: { type: 'boolean', description: 'Whether there is another page' },
    nextCursor: {
      type: 'string',
      description: 'Pass as cursor to get the next page; null when there is none',
      nullable: true,
    },
  },
}
