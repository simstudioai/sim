import { ErrorExtractorId } from '@/tools/error-extractors'
import {
  TABLEAU_PDF_ORIENTATIONS,
  TABLEAU_PDF_PAGE_TYPES,
  type TableauFileResponse,
  type TableauGetViewPdfParams,
} from '@/tools/tableau/types'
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

export const tableauGetViewPdfTool: ToolConfig<TableauGetViewPdfParams, TableauFileResponse> = {
  id: 'tableau_get_view_pdf',
  name: 'Tableau Get View PDF',
  description:
    'Render a Tableau view as a PDF, optionally filtered by field values. Tableau may return a cached render',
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
    pageType: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: `Page size: ${TABLEAU_PDF_PAGE_TYPES.join(', ')} (default Legal)`,
    },
    orientation: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Page orientation: Portrait or Landscape (default Portrait)',
    },
    ...TABLEAU_MAX_AGE_PARAM,
  },
  request: {
    ...TABLEAU_READ,
    url: (params) =>
      tableauSiteUrl(params, `/views/${tableauId(params.viewId, 'View ID')}/pdf`, {
        type: tableauOption(params.pageType, TABLEAU_PDF_PAGE_TYPES, 'Page type'),
        orientation: tableauOption(params.orientation, TABLEAU_PDF_ORIENTATIONS, 'Orientation'),
        ...tableauMaxAgeQuery(params),
        ...tableauViewFilterQuery(params.viewFilters),
      }),
    headers: (params) => ({ ...tableauHeaders(params), Accept: '*/*' }),
    responseType: 'binary',
  },
  transformResponse: (response, params) =>
    readTableauFile(
      response,
      `tableau-view-${params?.viewId?.trim() || 'export'}.pdf`,
      'application/pdf'
    ),
  outputs: {
    file: { type: 'file', description: 'The rendered view as a PDF' },
  },
}
