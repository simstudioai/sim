import { ErrorExtractorId } from '@/tools/error-extractors'
import type { TableauFileResponse, TableauGetViewImageParams } from '@/tools/tableau/types'
import {
  readTableauFile,
  TABLEAU_AUTH_PARAMS,
  TABLEAU_MAX_AGE_PARAM,
  TABLEAU_OAUTH,
  TABLEAU_READ,
  TABLEAU_VIEW_FILTERS_PARAM,
  tableauHeaders,
  tableauId,
  tableauMaxAgeQuery,
  tableauOption,
  tableauSiteUrl,
  tableauViewFilterQuery,
} from '@/tools/tableau/utils'
import type { ToolConfig } from '@/tools/types'

export const tableauGetViewImageTool: ToolConfig<TableauGetViewImageParams, TableauFileResponse> = {
  id: 'tableau_get_view_image',
  name: 'Tableau Get View Image',
  description:
    'Render a Tableau view as a PNG image, optionally filtered by field values. Tableau may return a cached render',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: ErrorExtractorId.TABLEAU_ERRORS,
  oauth: TABLEAU_OAUTH,
  params: {
    ...TABLEAU_AUTH_PARAMS,
    viewId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'View ID, from List Views or List Workbook Views',
    },
    ...TABLEAU_VIEW_FILTERS_PARAM,
    resolution: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Set to high for the highest pixel density; leave blank for the standard render',
    },
    ...TABLEAU_MAX_AGE_PARAM,
  },
  request: {
    ...TABLEAU_READ,
    url: (params) =>
      tableauSiteUrl(params, `/views/${tableauId(params.viewId, 'View ID')}/image`, {
        resolution: tableauOption(params.resolution, ['high'], 'Resolution'),
        ...tableauMaxAgeQuery(params),
        ...tableauViewFilterQuery(params.viewFilters),
      }),
    headers: (params) => ({ ...tableauHeaders(params), Accept: '*/*' }),
    responseType: 'binary',
  },
  transformResponse: (response, params) =>
    readTableauFile(response, `tableau-view-${params?.viewId?.trim() || 'image'}.png`, 'image/png'),
  outputs: {
    file: { type: 'file', description: 'The rendered view as a PNG image' },
  },
}
