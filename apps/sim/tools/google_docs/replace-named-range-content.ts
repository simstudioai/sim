import type {
  GoogleDocsReplaceNamedRangeContentResponse,
  GoogleDocsToolParams,
} from '@/tools/google_docs/types'
import { DOCUMENT_METADATA_OUTPUT } from '@/tools/google_docs/types'
import {
  batchUpdateUrl,
  buildTabsCriteria,
  jsonAuthHeaders,
  readBatchUpdateResponse,
  resolveTabId,
} from '@/tools/google_docs/utils'
import type { ToolConfig } from '@/tools/types'

export const replaceNamedRangeContentTool: ToolConfig<
  GoogleDocsToolParams,
  GoogleDocsReplaceNamedRangeContentResponse
> = {
  id: 'google_docs_replace_named_range_content',
  name: 'Replace Named Range Content in Google Docs Document',
  description:
    'Replace the content of a named range in a Google Docs document with new text, keeping the named range. If the named range spans several pieces of content, only the first is replaced and the rest are deleted.',
  version: '1.0',
  effect: 'write',
  oauth: {
    required: true,
    provider: 'google-docs',
  },
  params: {
    accessToken: {
      type: 'string',
      required: true,
      visibility: 'hidden',
      description: 'The access token for the Google Docs API',
    },
    documentId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'The ID of the document to update',
    },
    text: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'The text to put in place of the named range content',
    },
    namedRangeId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'The ID of the named range to replace. Provide exactly one of namedRangeId or namedRangeName.',
    },
    namedRangeName: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'The name of the named range(s) to replace. Every range with this name is replaced. Provide exactly one of namedRangeId or namedRangeName.',
    },
    tabId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'ID of the tab to replace in (from Read with includeTabsContent). When omitted, matching ranges in every tab are replaced.',
    },
  },
  request: {
    url: batchUpdateUrl,
    method: 'POST',
    headers: jsonAuthHeaders,
    body: (params) => {
      if (params.text === undefined || params.text === null) {
        throw new Error('text is required')
      }
      const namedRangeId = params.namedRangeId ? String(params.namedRangeId).trim() : ''
      const namedRangeName = params.namedRangeName ? String(params.namedRangeName).trim() : ''
      if (!namedRangeId && !namedRangeName) {
        throw new Error('Either namedRangeId or namedRangeName is required')
      }
      if (namedRangeId && namedRangeName) {
        throw new Error('Provide exactly one of namedRangeId or namedRangeName, not both')
      }
      return {
        requests: [
          {
            replaceNamedRangeContent: {
              text: String(params.text),
              ...(namedRangeId ? { namedRangeId } : { namedRangeName }),
              ...buildTabsCriteria(resolveTabId(params.tabId)),
            },
          },
        ],
      }
    },
  },

  transformResponse: async (response: Response) => {
    const { metadata } = await readBatchUpdateResponse(response)
    return { success: true, output: { updatedContent: true, metadata } }
  },

  outputs: {
    updatedContent: {
      type: 'boolean',
      description: 'Indicates if the named range content was replaced successfully',
    },
    metadata: DOCUMENT_METADATA_OUTPUT,
  },
}
