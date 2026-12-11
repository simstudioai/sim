import { ErrorExtractorId } from '@/tools/error-extractors'
import type {
  OneNoteListSectionsParams,
  OneNoteListSectionsResponse,
} from '@/tools/microsoft_onenote/types'
import {
  listQuery,
  mapSection,
  ONENOTE_BASE_URL,
  ONENOTE_READ_RETRY,
  oneNoteHeaders,
  oneNoteIdSegment,
  readGraphList,
  SECTION_OUTPUT_PROPERTIES,
} from '@/tools/microsoft_onenote/utils'
import type { ToolConfig } from '@/tools/types'

export const listSectionsTool: ToolConfig<OneNoteListSectionsParams, OneNoteListSectionsResponse> =
  {
    id: 'microsoft_onenote_list_sections',
    name: 'List OneNote Sections',
    description: 'List the sections in a OneNote notebook, sorted by name',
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
      notebookId: {
        type: 'string',
        required: true,
        visibility: 'user-or-llm',
        description: 'ID of the notebook whose sections to list (e.g., "1-6d2b5f8e-...")',
      },
      top: {
        type: 'number',
        required: false,
        visibility: 'user-or-llm',
        description: 'Maximum number of sections to return, from 1 to 100',
      },
      skip: {
        type: 'number',
        required: false,
        visibility: 'user-or-llm',
        description: 'Number of sections to skip, for reading the next batch',
      },
    },

    request: {
      url: (params) =>
        `${ONENOTE_BASE_URL}/notebooks/${oneNoteIdSegment(params.notebookId, 'notebookId')}/sections${listQuery(params)}`,
      method: 'GET',
      headers: (params) => oneNoteHeaders(params.accessToken),
      retry: ONENOTE_READ_RETRY,
    },

    transformResponse: async (response) => {
      const { items, hasMore } = await readGraphList(response, mapSection)
      return { success: true, output: { sections: items, hasMore } }
    },

    outputs: {
      sections: {
        type: 'array',
        description: 'Sections in the notebook',
        items: { type: 'object', properties: SECTION_OUTPUT_PROPERTIES },
      },
      hasMore: {
        type: 'boolean',
        description: 'Whether more sections exist; raise skip by the number returned to read them',
      },
    },
  }
