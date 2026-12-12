import { ErrorExtractorId } from '@/tools/error-extractors'
import type {
  OneNoteListNotebooksParams,
  OneNoteListNotebooksResponse,
} from '@/tools/microsoft_onenote/types'
import {
  listQuery,
  mapNotebook,
  NOTEBOOK_OUTPUT_PROPERTIES,
  ONENOTE_BASE_URL,
  ONENOTE_READ_RETRY,
  oneNoteHeaders,
  readGraphList,
} from '@/tools/microsoft_onenote/utils'
import type { ToolConfig } from '@/tools/types'

export const listNotebooksTool: ToolConfig<
  OneNoteListNotebooksParams,
  OneNoteListNotebooksResponse
> = {
  id: 'microsoft_onenote_list_notebooks',
  name: 'List OneNote Notebooks',
  description: "List the signed-in user's OneNote notebooks, sorted by name",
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
    top: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Maximum number of notebooks to return, from 1 to 100',
    },
    skip: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Number of notebooks to skip, for reading the next batch',
    },
  },

  request: {
    url: (params) => `${ONENOTE_BASE_URL}/notebooks${listQuery(params)}`,
    method: 'GET',
    headers: (params) => oneNoteHeaders(params.accessToken),
    retry: ONENOTE_READ_RETRY,
  },

  transformResponse: async (response) => {
    const { items, hasMore } = await readGraphList(response, mapNotebook)
    return { success: true, output: { notebooks: items, hasMore } }
  },

  outputs: {
    notebooks: {
      type: 'array',
      description: "The user's notebooks",
      items: { type: 'object', properties: NOTEBOOK_OUTPUT_PROPERTIES },
    },
    hasMore: {
      type: 'boolean',
      description: 'Whether more notebooks exist; raise skip by the number returned to read them',
    },
  },
}
