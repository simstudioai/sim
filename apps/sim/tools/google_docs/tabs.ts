import { toRecord } from '@sim/utils/object'
import type {
  GoogleDocsAddTabResponse,
  GoogleDocsTabChangeResponse,
  GoogleDocsToolParams,
} from '@/tools/google_docs/types'
import { DOCUMENT_METADATA_OUTPUT } from '@/tools/google_docs/types'
import {
  batchUpdateUrl,
  jsonAuthHeaders,
  parseOptionalNumber,
  readBatchUpdateResponse,
  requireIndex,
  requireString,
  resolveTabId,
} from '@/tools/google_docs/utils'
import type { ToolConfig } from '@/tools/types'

const ACCESS_TOKEN_PARAM = {
  type: 'string',
  required: true,
  visibility: 'hidden',
  description: 'The access token for the Google Docs API',
} as const

const DOCUMENT_ID_PARAM = {
  type: 'string',
  required: true,
  visibility: 'user-or-llm',
  description: 'The ID of the document',
} as const

const TAB_ID_PARAM = {
  type: 'string',
  required: true,
  visibility: 'user-or-llm',
  description: 'ID of the tab (from Read with includeTabsContent)',
} as const

export const addTabTool: ToolConfig<GoogleDocsToolParams, GoogleDocsAddTabResponse> = {
  id: 'google_docs_add_tab',
  name: 'Add Tab to Google Docs Document',
  description:
    'Add a new tab to a Google Docs document, optionally nested under another tab, and return its ID.',
  version: '1.0',
  effect: 'write',
  oauth: { required: true, provider: 'google-docs' },
  params: {
    accessToken: ACCESS_TOKEN_PARAM,
    documentId: DOCUMENT_ID_PARAM,
    title: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Title of the new tab. When omitted, Google picks a default title.',
    },
    parentTabId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'ID of the tab to nest the new tab under. When omitted, it is a top-level tab.',
    },
    tabIndex: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Zero-based position of the new tab among its siblings. When omitted, it is added last.',
    },
  },
  request: {
    url: batchUpdateUrl,
    method: 'POST',
    headers: jsonAuthHeaders,
    body: (params) => {
      const title = params.title?.trim()
      const parentTabId = resolveTabId(params.parentTabId)
      const index =
        parseOptionalNumber(params.tabIndex) === undefined
          ? undefined
          : requireIndex(params.tabIndex, 'tabIndex')
      return {
        requests: [
          {
            addDocumentTab: {
              tabProperties: {
                ...(title ? { title } : {}),
                ...(parentTabId ? { parentTabId } : {}),
                ...(index !== undefined ? { index } : {}),
              },
            },
          },
        ],
      }
    },
  },
  transformResponse: async (response: Response) => {
    const { replies, metadata } = await readBatchUpdateResponse(response)
    const props = toRecord(toRecord(toRecord(replies[0]).addDocumentTab).tabProperties)
    const readString = (value: unknown) => (typeof value === 'string' && value ? value : null)
    return {
      success: true,
      output: {
        tabId: readString(props.tabId),
        title: readString(props.title),
        index: typeof props.index === 'number' ? props.index : null,
        parentTabId: readString(props.parentTabId),
        metadata,
      },
    }
  },
  outputs: {
    tabId: { type: 'string', description: 'ID of the new tab', optional: true },
    title: { type: 'string', description: 'Title of the new tab', optional: true },
    index: { type: 'number', description: 'Zero-based index within its parent', optional: true },
    parentTabId: {
      type: 'string',
      description: 'ID of the parent tab, when nested',
      optional: true,
    },
    metadata: DOCUMENT_METADATA_OUTPUT,
  },
}

export const updateTabTool: ToolConfig<GoogleDocsToolParams, GoogleDocsTabChangeResponse> = {
  id: 'google_docs_update_tab',
  name: 'Rename Tab in Google Docs Document',
  description: 'Rename a tab in a Google Docs document.',
  version: '1.0',
  effect: 'write',
  oauth: { required: true, provider: 'google-docs' },
  params: {
    accessToken: ACCESS_TOKEN_PARAM,
    documentId: DOCUMENT_ID_PARAM,
    tabId: { ...TAB_ID_PARAM, description: 'ID of the tab to rename' },
    title: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'New title for the tab',
    },
  },
  request: {
    url: batchUpdateUrl,
    method: 'POST',
    headers: jsonAuthHeaders,
    body: (params) => ({
      requests: [
        {
          updateDocumentTabProperties: {
            tabProperties: {
              tabId: requireString(params.tabId, 'tabId'),
              title: requireString(params.title, 'title'),
            },
            fields: 'title',
          },
        },
      ],
    }),
  },
  transformResponse: async (response: Response, params?: GoogleDocsToolParams) => {
    const { metadata } = await readBatchUpdateResponse(response)
    return { success: true, output: { tabId: params?.tabId?.trim() ?? '', metadata } }
  },
  outputs: {
    tabId: { type: 'string', description: 'ID of the renamed tab' },
    metadata: DOCUMENT_METADATA_OUTPUT,
  },
}

export const deleteTabTool: ToolConfig<GoogleDocsToolParams, GoogleDocsTabChangeResponse> = {
  id: 'google_docs_delete_tab',
  name: 'Delete Tab from Google Docs Document',
  description:
    'Delete a tab and all its content from a Google Docs document. Its child tabs are deleted too.',
  version: '1.0',
  effect: 'write',
  oauth: { required: true, provider: 'google-docs' },
  params: {
    accessToken: ACCESS_TOKEN_PARAM,
    documentId: DOCUMENT_ID_PARAM,
    tabId: { ...TAB_ID_PARAM, description: 'ID of the tab to delete' },
  },
  request: {
    url: batchUpdateUrl,
    method: 'POST',
    headers: jsonAuthHeaders,
    body: (params) => ({
      requests: [{ deleteTab: { tabId: requireString(params.tabId, 'tabId') } }],
    }),
  },
  transformResponse: async (response: Response, params?: GoogleDocsToolParams) => {
    const { metadata } = await readBatchUpdateResponse(response)
    return { success: true, output: { tabId: params?.tabId?.trim() ?? '', metadata } }
  },
  outputs: {
    tabId: { type: 'string', description: 'ID of the deleted tab' },
    metadata: DOCUMENT_METADATA_OUTPUT,
  },
}
