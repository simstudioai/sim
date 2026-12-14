import { ErrorExtractorId } from '@/tools/error-extractors'
import type {
  OneNoteDeletePageParams,
  OneNoteDeletePageResponse,
} from '@/tools/microsoft_onenote/types'
import { ONENOTE_BASE_URL, oneNoteHeaders, oneNoteIdSegment } from '@/tools/microsoft_onenote/utils'
import type { ToolConfig } from '@/tools/types'

export const deletePageTool: ToolConfig<OneNoteDeletePageParams, OneNoteDeletePageResponse> = {
  id: 'microsoft_onenote_delete_page',
  name: 'Delete OneNote Page',
  description: 'Delete a OneNote page',
  version: '1.0.0',
  effect: 'write',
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
      description: 'ID of the page to delete',
    },
  },

  request: {
    url: (params) => `${ONENOTE_BASE_URL}/pages/${oneNoteIdSegment(params.pageId, 'pageId')}`,
    method: 'DELETE',
    headers: (params) => oneNoteHeaders(params.accessToken),
  },

  transformResponse: async (_response, params) => ({
    success: true,
    output: { pageId: params?.pageId?.trim() ?? '', deleted: true },
  }),

  dryRunOutput: (params) => ({ pageId: params.pageId?.trim() ?? '', deleted: true }),

  outputs: {
    pageId: { type: 'string', description: 'ID of the deleted page' },
    deleted: { type: 'boolean', description: 'Whether the page was deleted' },
  },
}
