import { ErrorExtractorId } from '@/tools/error-extractors'
import type {
  OneNoteCreateNotebookParams,
  OneNoteCreateNotebookResponse,
} from '@/tools/microsoft_onenote/types'
import {
  mapNotebook,
  NOTEBOOK_OUTPUT_PROPERTIES,
  oneNoteBaseUrl,
  oneNoteHeaders,
  requireDisplayName,
} from '@/tools/microsoft_onenote/utils'
import type { ToolConfig } from '@/tools/types'

export const createNotebookTool: ToolConfig<
  OneNoteCreateNotebookParams,
  OneNoteCreateNotebookResponse
> = {
  id: 'microsoft_onenote_create_notebook',
  name: 'Create OneNote Notebook',
  description: "Create a notebook in the signed-in user's OneNote",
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
    displayName: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description:
        'Notebook name: unique among your notebooks, up to 128 characters, without ? * / : < > | \' or "',
    },
  },

  request: {
    url: () => `${oneNoteBaseUrl()}/notebooks`,
    method: 'POST',
    headers: (params) => oneNoteHeaders(params.accessToken, 'application/json'),
    body: (params) => ({ displayName: requireDisplayName(params.displayName, 'Notebook name') }),
  },

  transformResponse: async (response) => {
    const notebook = await response.json()
    return { success: true, output: { notebook: mapNotebook(notebook) } }
  },

  outputs: {
    notebook: {
      type: 'object',
      description: 'The created notebook',
      properties: NOTEBOOK_OUTPUT_PROPERTIES,
    },
  },
}
