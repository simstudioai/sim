import type {
  GoogleDocsReplaceImageResponse,
  GoogleDocsToolParams,
} from '@/tools/google_docs/types'
import { DOCUMENT_METADATA_OUTPUT } from '@/tools/google_docs/types'
import {
  batchUpdateUrl,
  jsonAuthHeaders,
  readBatchUpdateResponse,
  requireString,
  resolveTabId,
} from '@/tools/google_docs/utils'
import type { ToolConfig } from '@/tools/types'

export const replaceImageTool: ToolConfig<GoogleDocsToolParams, GoogleDocsReplaceImageResponse> = {
  id: 'google_docs_replace_image',
  name: 'Replace Image in Google Docs Document',
  description:
    'Replace an existing image in a Google Docs document with a new image from a public URL. The new image is scaled and centered to fill the original bounds, cropping where needed.',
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
      description: 'The ID of the document holding the image',
    },
    imageObjectId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description:
        'Object ID of the image to replace (the objectId Insert Image returns, or the inline object ID from the Docs API documents.get)',
    },
    imageUrl: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description:
        'Public URL of the new image: PNG, JPEG, or GIF, under 50 MB and 25 megapixels, with a URL of at most 2 KB',
    },
    tabId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'ID of the tab holding the image (from Read with includeTabsContent). When omitted, the first tab is used.',
    },
  },
  request: {
    url: batchUpdateUrl,
    method: 'POST',
    headers: jsonAuthHeaders,
    body: (params) => {
      const tabId = resolveTabId(params.tabId)
      return {
        requests: [
          {
            replaceImage: {
              imageObjectId: requireString(params.imageObjectId, 'imageObjectId'),
              uri: requireString(params.imageUrl, 'imageUrl'),
              imageReplaceMethod: 'CENTER_CROP',
              ...(tabId ? { tabId } : {}),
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
      description: 'Indicates if the image was replaced successfully',
    },
    metadata: DOCUMENT_METADATA_OUTPUT,
  },
}
