import { ErrorExtractorId } from '@/tools/error-extractors'
import type {
  OneNoteCreateSectionParams,
  OneNoteCreateSectionResponse,
} from '@/tools/microsoft_onenote/types'
import {
  mapSection,
  ONENOTE_BASE_URL,
  oneNoteHeaders,
  oneNoteIdSegment,
  requireDisplayName,
  SECTION_OUTPUT_PROPERTIES,
} from '@/tools/microsoft_onenote/utils'
import type { ToolConfig } from '@/tools/types'

export const createSectionTool: ToolConfig<
  OneNoteCreateSectionParams,
  OneNoteCreateSectionResponse
> = {
  id: 'microsoft_onenote_create_section',
  name: 'Create OneNote Section',
  description: 'Create a section in a OneNote notebook',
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
    notebookId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'ID of the notebook to add the section to',
    },
    displayName: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description:
        'Section name: unique in the notebook, up to 50 characters, without ? * / : < > | & # \' " % or ~',
    },
  },

  request: {
    url: (params) =>
      `${ONENOTE_BASE_URL}/notebooks/${oneNoteIdSegment(params.notebookId, 'notebookId')}/sections`,
    method: 'POST',
    headers: (params) => oneNoteHeaders(params.accessToken, 'application/json'),
    body: (params) => ({ displayName: requireDisplayName(params.displayName, 'Section name') }),
  },

  transformResponse: async (response) => {
    const section = await response.json()
    return { success: true, output: { section: mapSection(section) } }
  },

  outputs: {
    section: {
      type: 'object',
      description: 'The created section',
      properties: SECTION_OUTPUT_PROPERTIES,
    },
  },
}
