import { toStringOrNull } from '@sim/utils/coerce'
import { toArray, toRecord } from '@sim/utils/object'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { FigmaLibraryActionsParams, FigmaLibraryAnalyticsResponse } from '@/tools/figma/types'
import {
  FIGMA_AUTH_PARAMS,
  FIGMA_OAUTH,
  FIGMA_READ,
  figmaDate,
  figmaLibraryAssetType,
  figmaLibraryGroupBy,
  figmaUrl,
} from '@/tools/figma/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const figmaGetLibraryActionsTool: ToolConfig<
  FigmaLibraryActionsParams,
  FigmaLibraryAnalyticsResponse
> = {
  id: 'figma_get_library_actions',
  name: 'Figma Get Library Actions',
  description:
    'Weekly counts of how often the components, styles or variables of a Figma library were inserted and detached, by asset or by team. Enterprise plans only.',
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
      description: 'Break the data down by asset or by team',
    },
    startDate: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Earliest week to include, as YYYY-MM-DD, rounded back to the start of its week. Defaults to a year ago',
    },
    endDate: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Latest week to include, as YYYY-MM-DD, rounded forward to the end of its week. Defaults to the latest computed week',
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
        `/v1/analytics/libraries/${safeUrlPathSegment(params.fileKey, 'fileKey')}/${assetType}/actions`,
        {
          group_by: figmaLibraryGroupBy(params.groupBy, assetType, 'team'),
          start_date: figmaDate(params.startDate, 'startDate'),
          end_date: figmaDate(params.endDate, 'endDate'),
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
        'One row per week and asset or team: week, insertions and detachments, plus component_key, component_name, component_set_key, component_set_name (components), style_key, style_name, style_type (styles), variable_key, variable_name, variable_type, collection_key, collection_name (variables), or team_name and workspace_name when grouped by team',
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
