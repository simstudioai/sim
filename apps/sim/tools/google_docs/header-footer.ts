import { toRecord } from '@sim/utils/object'
import type {
  GoogleDocsCreateFooterResponse,
  GoogleDocsCreateHeaderResponse,
  GoogleDocsToolParams,
} from '@/tools/google_docs/types'
import { DOCUMENT_METADATA_OUTPUT } from '@/tools/google_docs/types'
import {
  batchUpdateUrl,
  jsonAuthHeaders,
  readBatchUpdateResponse,
  resolveTabId,
} from '@/tools/google_docs/utils'
import type { ToolConfig } from '@/tools/types'

/**
 * A `createHeader`/`createFooter` body. Without a tab it omits `sectionBreakLocation`, so the
 * header or footer applies to the first tab's document style; with one it names that tab's first
 * section break (index 0), which applies it to that tab's document style.
 */
function buildHeaderFooterRequest(params: GoogleDocsToolParams) {
  const tabId = resolveTabId(params.tabId)
  return {
    type: 'DEFAULT',
    ...(tabId ? { sectionBreakLocation: { index: 0, tabId } } : {}),
  }
}

const headerFooterParams = (kind: 'header' | 'footer'): GoogleDocsHeaderFooterParams => ({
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
    description: `The ID of the document to add the ${kind} to`,
  },
  tabId: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: `ID of the tab to add the ${kind} to (from Read with includeTabsContent). When omitted, the first tab is used.`,
  },
})

type GoogleDocsHeaderFooterParams = ToolConfig<
  GoogleDocsToolParams,
  GoogleDocsCreateHeaderResponse
>['params']

export const createHeaderTool: ToolConfig<GoogleDocsToolParams, GoogleDocsCreateHeaderResponse> = {
  id: 'google_docs_create_header',
  name: 'Create Header in Google Docs Document',
  description:
    'Add an empty default header to a Google Docs document and return its ID. Write into it with Insert Text, passing the headerId as the segment ID. Fails if the document already has a default header.',
  version: '1.0',
  effect: 'write',
  oauth: { required: true, provider: 'google-docs' },
  params: headerFooterParams('header'),
  request: {
    url: batchUpdateUrl,
    method: 'POST',
    headers: jsonAuthHeaders,
    body: (params) => ({ requests: [{ createHeader: buildHeaderFooterRequest(params) }] }),
  },
  transformResponse: async (response: Response) => {
    const { replies, metadata } = await readBatchUpdateResponse(response)
    const headerId = toRecord(toRecord(replies[0]).createHeader).headerId
    return {
      success: true,
      output: { headerId: typeof headerId === 'string' ? headerId : null, metadata },
    }
  },
  outputs: {
    headerId: { type: 'string', description: 'ID of the created header', optional: true },
    metadata: DOCUMENT_METADATA_OUTPUT,
  },
}

export const createFooterTool: ToolConfig<GoogleDocsToolParams, GoogleDocsCreateFooterResponse> = {
  id: 'google_docs_create_footer',
  name: 'Create Footer in Google Docs Document',
  description:
    'Add an empty default footer to a Google Docs document and return its ID. Write into it with Insert Text, passing the footerId as the segment ID. Fails if the document already has a default footer.',
  version: '1.0',
  effect: 'write',
  oauth: { required: true, provider: 'google-docs' },
  params: headerFooterParams('footer'),
  request: {
    url: batchUpdateUrl,
    method: 'POST',
    headers: jsonAuthHeaders,
    body: (params) => ({ requests: [{ createFooter: buildHeaderFooterRequest(params) }] }),
  },
  transformResponse: async (response: Response) => {
    const { replies, metadata } = await readBatchUpdateResponse(response)
    const footerId = toRecord(toRecord(replies[0]).createFooter).footerId
    return {
      success: true,
      output: { footerId: typeof footerId === 'string' ? footerId : null, metadata },
    }
  },
  outputs: {
    footerId: { type: 'string', description: 'ID of the created footer', optional: true },
    metadata: DOCUMENT_METADATA_OUTPUT,
  },
}
