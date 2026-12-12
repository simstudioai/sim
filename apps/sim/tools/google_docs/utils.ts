import { isRecordLike, toRecord } from '@sim/utils/object'
import { safeUrlPathSegment } from '@/tools/url-path'

/**
 * Resolve the document ID for a Docs API request, preferring the selected
 * document ID and falling back to a manually entered one. Throws when neither
 * is present so callers fail loudly before issuing a request.
 */
export function resolveDocumentId(params: {
  documentId?: string
  manualDocumentId?: string
}): string {
  const documentId = params.documentId?.trim() || params.manualDocumentId?.trim()
  if (!documentId) {
    throw new Error('Document ID is required')
  }
  return safeUrlPathSegment(documentId, 'documentId')
}

/**
 * Normalize an optional tab ID. Returns `undefined` when absent or blank so the
 * request targets the document's first tab, matching the API default.
 */
export function resolveTabId(tabId: unknown, label = 'Tab ID'): string | undefined {
  if (tabId === undefined || tabId === null) return undefined
  if (typeof tabId !== 'string') throw new Error(`${label} must be a string`)
  const trimmed = tabId.trim()
  return trimmed || undefined
}

/**
 * Parse an optional numeric param that may arrive as a number or a numeric
 * string (agent tool-calls). Returns `undefined` when absent or not finite.
 */
export function parseOptionalNumber(value: unknown): number | undefined {
  if (value === undefined || value === null || typeof value === 'boolean') return undefined
  if (typeof value === 'string' && value.trim() === '') return undefined
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : undefined
}

/**
 * Build a `Location` for a batchUpdate request when an insertion index is
 * provided, otherwise fall back to `endOfSegmentLocation` (end of the segment).
 * The body opens with a section break at index 0, so a body insert needs a
 * positive index; a header or footer segment starts its text at index 0.
 */
export function buildInsertLocation(
  rawIndex?: unknown,
  tabId?: string,
  segmentId?: string
):
  | { location: { index: number; tabId?: string; segmentId?: string } }
  | { endOfSegmentLocation: { tabId?: string; segmentId?: string } } {
  const target = { ...(segmentId ? { segmentId } : {}), ...(tabId ? { tabId } : {}) }
  const index = parseOptionalNumber(rawIndex)
  if (index !== undefined && index >= (segmentId ? 0 : 1)) {
    return { location: { index, ...target } }
  }
  return { endOfSegmentLocation: target }
}

/**
 * Build and validate a Docs API `Range` from a start and end character index.
 * The Docs API requires `endIndex` to be strictly greater than `startIndex`.
 * Throws when either index is missing or the range is empty/inverted so callers
 * fail loudly before issuing a request.
 */
export function buildContentRange(
  startIndex: unknown,
  endIndex: unknown,
  tabId?: string
): { startIndex: number; endIndex: number; tabId?: string } {
  const start = Number(startIndex)
  const end = Number(endIndex)
  if (!Number.isFinite(start) || !Number.isFinite(end)) {
    throw new Error('startIndex and endIndex are required')
  }
  if (end <= start) {
    throw new Error('endIndex must be greater than startIndex')
  }
  return { startIndex: start, endIndex: end, ...(tabId ? { tabId } : {}) }
}

/** `tabsCriteria` scoping a request to one tab, or nothing (every tab) when no tab is given. */
export function buildTabsCriteria(tabId?: string): { tabsCriteria?: { tabIds: string[] } } {
  return tabId ? { tabsCriteria: { tabIds: [tabId] } } : {}
}

/**
 * Build canonical Google Docs metadata from a batchUpdate response. The
 * `documentId` is taken from the response body when present, otherwise parsed
 * from the request URL (`.../documents/{id}:batchUpdate`).
 */
export function buildBatchUpdateMetadata(
  data: { documentId?: string },
  responseUrl: string
): { documentId: string; title: string; mimeType: string; url: string } {
  let documentId = data.documentId ?? ''
  if (!documentId) {
    const urlParts = responseUrl.split('/')
    for (let i = 0; i < urlParts.length; i++) {
      if (urlParts[i] === 'documents' && i + 1 < urlParts.length) {
        documentId = urlParts[i + 1].split(':')[0]
        break
      }
    }
  }

  return {
    documentId,
    title: 'Updated Document',
    mimeType: 'application/vnd.google-apps.document',
    url: `https://docs.google.com/document/d/${documentId}/edit`,
  }
}

export function batchUpdateUrl(params: { documentId?: string; manualDocumentId?: string }): string {
  return `https://docs.googleapis.com/v1/documents/${resolveDocumentId(params)}:batchUpdate`
}

export function jsonAuthHeaders(params: { accessToken?: string }): Record<string, string> {
  if (!params.accessToken) {
    throw new Error('Access token is required')
  }
  return {
    Authorization: `Bearer ${params.accessToken}`,
    'Content-Type': 'application/json',
  }
}

interface BatchUpdateResult {
  replies: unknown[]
  metadata: ReturnType<typeof buildBatchUpdateMetadata>
}

/** Parses a `documents.batchUpdate` response into its replies and the document's metadata. */
export async function readBatchUpdateResponse(response: Response): Promise<BatchUpdateResult> {
  const responseText = await response.text()
  const data = responseText.trim() ? JSON.parse(responseText) : {}
  return {
    replies: Array.isArray(data.replies) ? data.replies : [],
    metadata: buildBatchUpdateMetadata(data, response.url),
  }
}

/** A required string param, trimmed, or an error naming it when blank. */
export function requireString(value: unknown, label: string): string {
  const trimmed = typeof value === 'string' ? value.trim() : value == null ? '' : String(value)
  if (!trimmed) {
    throw new Error(`${label} is required`)
  }
  return trimmed
}

/** A required non-negative integer param, or an error naming it. */
export function requireIndex(value: unknown, label: string): number {
  const parsed = parseOptionalNumber(value)
  if (parsed === undefined || !Number.isInteger(parsed) || parsed < 0) {
    throw new Error(`${label} must be a non-negative integer`)
  }
  return parsed
}

function readString(value: unknown): string | undefined {
  return typeof value === 'string' && value ? value : undefined
}

/**
 * Visible text of one paragraph element. Smart chips (person, rich link, date)
 * render as text in the document, so they are included alongside text runs.
 */
function extractParagraphElementText(element: unknown): string {
  if (!isRecordLike(element)) return ''
  const { textRun, person, richLink, dateElement } = element
  if (isRecordLike(textRun)) return readString(textRun.content) ?? ''
  if (isRecordLike(person) && isRecordLike(person.personProperties)) {
    const props = person.personProperties
    return readString(props.name) ?? readString(props.email) ?? ''
  }
  if (isRecordLike(richLink) && isRecordLike(richLink.richLinkProperties)) {
    const props = richLink.richLinkProperties
    return readString(props.title) ?? readString(props.uri) ?? ''
  }
  if (isRecordLike(dateElement) && isRecordLike(dateElement.dateElementProperties)) {
    return readString(dateElement.dateElementProperties.displayText) ?? ''
  }
  return ''
}

function extractStructuralElementsText(content: unknown): string {
  if (!Array.isArray(content)) return ''
  let text = ''
  for (const element of content) {
    if (!isRecordLike(element)) continue
    const { paragraph, table } = element
    if (isRecordLike(paragraph) && Array.isArray(paragraph.elements)) {
      for (const paragraphElement of paragraph.elements) {
        text += extractParagraphElementText(paragraphElement)
      }
    } else if (isRecordLike(table) && Array.isArray(table.tableRows)) {
      for (const tableRow of table.tableRows) {
        if (!isRecordLike(tableRow) || !Array.isArray(tableRow.tableCells)) continue
        for (const tableCell of tableRow.tableCells) {
          if (isRecordLike(tableCell)) text += extractStructuralElementsText(tableCell.content)
        }
      }
    }
  }
  return text
}

/**
 * Extract the visible body text of a document (or a `DocumentTab`, which has
 * the same `body` shape): paragraphs, smart chips, and table cells
 * (including nested tables).
 */
export function extractTextFromDocument(document: unknown): string {
  if (!isRecordLike(document) || !isRecordLike(document.body)) return ''
  return extractStructuralElementsText(document.body.content)
}

/** A table in a document body: where it starts (the table operations' `tableStartIndex`) and its size. */
export interface GoogleDocsTableLocation {
  startIndex: number
  rows: number | null
  columns: number | null
}

/** The top-level tables of a document (or `DocumentTab`) body, in document order. */
export function listDocumentTables(document: unknown): GoogleDocsTableLocation[] {
  if (!isRecordLike(document) || !isRecordLike(document.body)) return []
  const content = document.body.content
  if (!Array.isArray(content)) return []
  const tables: GoogleDocsTableLocation[] = []
  for (const element of content) {
    if (!isRecordLike(element) || !isRecordLike(element.table)) continue
    if (typeof element.startIndex !== 'number') continue
    const { rows, columns } = element.table
    tables.push({
      startIndex: element.startIndex,
      rows: typeof rows === 'number' ? rows : null,
      columns: typeof columns === 'number' ? columns : null,
    })
  }
  return tables
}

export interface GoogleDocsTabContent {
  tabId: string | null
  title: string | null
  parentTabId: string | null
  index: number | null
  nestingLevel: number | null
  content: string
  tables: GoogleDocsTableLocation[]
}

/**
 * Flatten a document's `tabs` tree (populated when `includeTabsContent=true`)
 * depth-first into one entry per tab with its extracted text.
 */
export function flattenDocumentTabs(tabs: unknown): GoogleDocsTabContent[] {
  if (!Array.isArray(tabs)) return []
  const out: GoogleDocsTabContent[] = []
  const visit = (list: unknown[]) => {
    for (const tab of list) {
      if (!isRecordLike(tab)) continue
      const props = toRecord(tab.tabProperties)
      out.push({
        tabId: readString(props.tabId) ?? null,
        title: readString(props.title) ?? null,
        parentTabId: readString(props.parentTabId) ?? null,
        index: typeof props.index === 'number' ? props.index : null,
        nestingLevel: typeof props.nestingLevel === 'number' ? props.nestingLevel : null,
        content: extractTextFromDocument(tab.documentTab),
        tables: listDocumentTables(tab.documentTab),
      })
      if (Array.isArray(tab.childTabs)) visit(tab.childTabs)
    }
  }
  visit(tabs)
  return out
}
