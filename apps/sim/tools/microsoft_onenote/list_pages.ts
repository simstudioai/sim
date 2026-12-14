import { ErrorExtractorId } from '@/tools/error-extractors'
import type {
  OneNoteListPagesParams,
  OneNoteListPagesResponse,
} from '@/tools/microsoft_onenote/types'
import {
  listQuery,
  mapPage,
  ONENOTE_BASE_URL,
  ONENOTE_READ_RETRY,
  oneNoteHeaders,
  oneNoteIdSegment,
  PAGE_OUTPUT_PROPERTIES,
  readGraphList,
} from '@/tools/microsoft_onenote/utils'
import type { ToolConfig } from '@/tools/types'

/**
 * Lists one section's pages. Listing every page through `/me/onenote/pages`
 * fails with 400 once an account has many sections, so pages are always read
 * section by section.
 *
 * @see https://learn.microsoft.com/en-us/graph/onenote-best-practices
 */
export const listPagesTool: ToolConfig<OneNoteListPagesParams, OneNoteListPagesResponse> = {
  id: 'microsoft_onenote_list_pages',
  name: 'List OneNote Pages',
  description: 'List the pages in a OneNote section, most recently changed first',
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
    sectionId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'ID of the section whose pages to list',
    },
    top: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Maximum number of pages to return, from 1 to 100. Defaults to 20',
    },
    skip: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Number of pages to skip, for reading the next batch',
    },
  },

  request: {
    url: (params) =>
      `${ONENOTE_BASE_URL}/sections/${oneNoteIdSegment(params.sectionId, 'sectionId')}/pages${listQuery(params, 'pagelevel=true')}`,
    method: 'GET',
    headers: (params) => oneNoteHeaders(params.accessToken),
    retry: ONENOTE_READ_RETRY,
  },

  transformResponse: async (response) => {
    const { items, hasMore } = await readGraphList(response, mapPage)
    return { success: true, output: { pages: items, hasMore } }
  },

  outputs: {
    pages: {
      type: 'array',
      description: 'Pages in the section',
      items: { type: 'object', properties: PAGE_OUTPUT_PROPERTIES },
    },
    hasMore: {
      type: 'boolean',
      description: 'Whether more pages exist; raise skip by the number returned to read them',
    },
  },
}
