import { ErrorExtractorId } from '@/tools/error-extractors'
import type {
  OneNoteGetPageContentParams,
  OneNoteGetPageContentResponse,
} from '@/tools/microsoft_onenote/types'
import {
  ONENOTE_BASE_URL,
  ONENOTE_READ_RETRY,
  oneNoteHeaders,
  oneNoteIdSegment,
} from '@/tools/microsoft_onenote/utils'
import type { ToolConfig } from '@/tools/types'

export const getPageContentTool: ToolConfig<
  OneNoteGetPageContentParams,
  OneNoteGetPageContentResponse
> = {
  id: 'microsoft_onenote_get_page_content',
  name: 'Get OneNote Page Content',
  description: 'Read the HTML content of a OneNote page',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: ErrorExtractorId.MICROSOFT_ONENOTE_ERRORS,

  oauth: {
    required: true,
    provider: 'microsoft-onenote',
  },

  params: {
    accessToken: {
      type: 'string',
      required: true,
      visibility: 'hidden',
      description: 'The access token for the Microsoft Graph OneNote API',
    },
    pageId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'ID of the page to read',
    },
    includeIds: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Include the generated element IDs that Update Page needs to replace specific elements',
    },
  },

  request: {
    url: (params) =>
      `${ONENOTE_BASE_URL}/pages/${oneNoteIdSegment(params.pageId, 'pageId')}/content${params.includeIds ? '?includeIDs=true' : ''}`,
    method: 'GET',
    headers: (params) => oneNoteHeaders(params.accessToken),
    retry: ONENOTE_READ_RETRY,
  },

  transformResponse: async (response, params) => ({
    success: true,
    output: { pageId: params?.pageId?.trim() ?? '', content: await response.text() },
  }),

  outputs: {
    pageId: { type: 'string', description: 'ID of the page that was read' },
    content: { type: 'string', description: 'The page content as HTML' },
  },
}
