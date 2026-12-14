import { ErrorExtractorId } from '@/tools/error-extractors'
import type {
  OneNotePageChange,
  OneNoteUpdatePageParams,
  OneNoteUpdatePageResponse,
} from '@/tools/microsoft_onenote/types'
import {
  assertWithinRequestLimit,
  ONENOTE_BASE_URL,
  oneNoteHeaders,
  oneNoteIdSegment,
} from '@/tools/microsoft_onenote/utils'
import type { ToolConfig } from '@/tools/types'

const ACTIONS = new Set(['append', 'insert', 'prepend', 'replace'])
const POSITIONS = new Set(['after', 'before'])

/**
 * Checks the PATCH command list before it is sent, so a malformed change fails
 * with a message naming the field rather than a bare Graph 400.
 *
 * @see https://learn.microsoft.com/en-us/graph/onenote-update-page
 */
function parseOneNotePageChanges(input: unknown): OneNotePageChange[] {
  let value = input
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value)
    } catch {
      throw new Error('Changes must be a JSON array of {target, action, position, content}')
    }
  }
  if (!Array.isArray(value) || value.length === 0) {
    throw new Error('Changes must be a non-empty JSON array of {target, action, position, content}')
  }
  return value.map((change, index) => {
    const label = `Change ${index + 1}`
    if (!change || typeof change !== 'object') throw new Error(`${label} must be an object`)
    const { target, action, position, content } = change as Record<string, unknown>
    if (typeof target !== 'string' || !target.trim()) {
      throw new Error(`${label} needs a target: "body", "title", "#data-id", or a generated ID`)
    }
    if (typeof action !== 'string' || !ACTIONS.has(action)) {
      throw new Error(`${label} action must be append, insert, prepend, or replace`)
    }
    if (position !== undefined && (typeof position !== 'string' || !POSITIONS.has(position))) {
      throw new Error(`${label} position must be after or before`)
    }
    if (typeof content !== 'string') throw new Error(`${label} needs HTML content`)
    return {
      target: target.trim(),
      action: action as OneNotePageChange['action'],
      ...(position ? { position: position as OneNotePageChange['position'] } : {}),
      content,
    }
  })
}

export const updatePageTool: ToolConfig<OneNoteUpdatePageParams, OneNoteUpdatePageResponse> = {
  id: 'microsoft_onenote_update_page',
  name: 'Update OneNote Page',
  description: 'Append, insert, or replace content on a OneNote page',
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
    pageId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'ID of the page to update',
    },
    changes: {
      type: 'json',
      required: true,
      visibility: 'user-or-llm',
      description:
        'JSON array of changes, each {target, action, position, content}. target is "body", "title", "#data-id", or a generated element ID from Get Page Content with includeIds. action is append, insert, prepend, or replace; position is after (default) or before; content is HTML. Example: [{"target":"body","action":"append","content":"<p>Follow-up</p>"}]',
    },
  },

  request: {
    url: (params) =>
      `${ONENOTE_BASE_URL}/pages/${oneNoteIdSegment(params.pageId, 'pageId')}/content`,
    method: 'PATCH',
    headers: (params) => oneNoteHeaders(params.accessToken, 'application/json'),
    body: (params) =>
      assertWithinRequestLimit(JSON.stringify(parseOneNotePageChanges(params.changes))),
  },

  transformResponse: async (_response, params) => ({
    success: true,
    output: { pageId: params?.pageId?.trim() ?? '', updated: true },
  }),

  dryRunOutput: (params) => ({ pageId: params.pageId?.trim() ?? '', updated: true }),

  outputs: {
    pageId: { type: 'string', description: 'ID of the updated page' },
    updated: { type: 'boolean', description: 'Whether OneNote accepted the changes' },
  },
}
