import { ErrorExtractorId } from '@/tools/error-extractors'
import type {
  OneNoteCreatePageParams,
  OneNoteCreatePageResponse,
} from '@/tools/microsoft_onenote/types'
import {
  assertWithinRequestLimit,
  mapPage,
  ONENOTE_BASE_URL,
  oneNoteHeaders,
  oneNoteIdSegment,
  PAGE_OUTPUT_PROPERTIES,
} from '@/tools/microsoft_onenote/utils'
import { escapeHtml } from '@/tools/sharepoint/utils'
import type { ToolConfig } from '@/tools/types'

const FULL_DOCUMENT_PATTERN = /^\s*(<!doctype\s|<html[\s>])/i

/** Escapes plain text and keeps its line breaks, one paragraph per line. */
function plainTextToHtml(text: string): string {
  return text
    .split(/\r?\n/)
    .map((line) => `<p>${escapeHtml(line)}</p>`)
    .join('')
}

/**
 * OneNote takes the page title from `<title>` in the document head, so body
 * content is wrapped in a full document. HTML that is already a complete
 * document is sent unchanged, with its own title.
 */
function buildOneNotePageHtml(
  params: Pick<OneNoteCreatePageParams, 'title' | 'content' | 'contentFormat'>
) {
  const content = typeof params.content === 'string' ? params.content : ''
  if (!content.trim()) throw new Error('Page content is required')
  const isText = params.contentFormat === 'text'
  if (!isText && FULL_DOCUMENT_PATTERN.test(content)) {
    if (params.title?.trim()) {
      throw new Error(
        'Content is already a full HTML document; set the title in its <title> element instead'
      )
    }
    return assertWithinRequestLimit(content)
  }
  const title = params.title?.trim() ? `<title>${escapeHtml(params.title.trim())}</title>` : ''
  const body = isText ? plainTextToHtml(content) : content
  return assertWithinRequestLimit(
    `<!DOCTYPE html><html><head>${title}</head><body>${body}</body></html>`
  )
}

export const createPageTool: ToolConfig<OneNoteCreatePageParams, OneNoteCreatePageResponse> = {
  id: 'microsoft_onenote_create_page',
  name: 'Create OneNote Page',
  description: 'Create a page in a OneNote section from HTML or plain text',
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
    sectionId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'ID of the section to add the page to',
    },
    title: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Page title',
    },
    content: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description:
        'Page body. As HTML: paragraphs, headings, lists, tables, and images by public URL. As text: escaped, one paragraph per line. Up to 4 MB',
    },
    contentFormat: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'How to read content: "html" (default) or "text"',
    },
  },

  request: {
    url: (params) =>
      `${ONENOTE_BASE_URL}/sections/${oneNoteIdSegment(params.sectionId, 'sectionId')}/pages`,
    method: 'POST',
    headers: (params) => oneNoteHeaders(params.accessToken, 'text/html'),
    body: (params) => buildOneNotePageHtml(params),
  },

  transformResponse: async (response) => {
    const page = await response.json()
    return { success: true, output: { page: mapPage(page) } }
  },

  outputs: {
    page: {
      type: 'object',
      description: 'The created page',
      properties: PAGE_OUTPUT_PROPERTIES,
    },
  },
}
