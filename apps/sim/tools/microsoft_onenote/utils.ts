import { microsoftGraphUrl } from '@/lib/credentials/microsoft-endpoints'
import type { OneNoteNotebook, OneNotePage, OneNoteSection } from '@/tools/microsoft_onenote/types'
import { getGraphNextPageUrl } from '@/tools/sharepoint/utils'
import type { OutputProperty, ToolRetryConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

/** The signed-in user's own notebooks; group and SharePoint notebooks need `Notes.ReadWrite.All`, which is not requested. */
/** The signed-in user's OneNote root on the deployment's Microsoft Graph. */
export function oneNoteBaseUrl(): string {
  return microsoftGraphUrl('/v1.0/me/onenote')
}

/** Microsoft Graph rejects any request body over 4 MB with 413. */
const ONENOTE_MAX_REQUEST_BYTES = 4 * 1024 * 1024

/** OneNote caps `$top` at 100 (error 20129). */
const ONENOTE_MAX_PAGE_SIZE = 100

/**
 * OneNote allows 120 requests per minute per app per user and sends no
 * `Retry-After` on 429, so reads back off from a few seconds on their own.
 * Writes are never retried: a create that timed out may already exist.
 *
 * @see https://learn.microsoft.com/en-us/graph/throttling-limits#onenote-service-limits
 */
export const ONENOTE_READ_RETRY: ToolRetryConfig = {
  enabled: true,
  maxRetries: 2,
  initialDelayMs: 2000,
  maxDelayMs: 30000,
  retryIdempotentOnly: true,
}

export function oneNoteHeaders(
  accessToken: string | undefined,
  contentType?: string
): Record<string, string> {
  if (!accessToken) throw new Error('Access token is required')
  return {
    Authorization: `Bearer ${accessToken}`,
    ...(contentType ? { 'Content-Type': contentType } : {}),
  }
}

export function oneNoteIdSegment(value: string | undefined, paramName: string): string {
  const trimmed = value?.trim()
  if (!trimmed) throw new Error(`${paramName} is required`)
  return safeUrlPathSegment(trimmed, paramName)
}

export function requireDisplayName(value: string | undefined, label: string): string {
  const trimmed = value?.trim()
  if (!trimmed) throw new Error(`${label} is required`)
  return trimmed
}

const TOO_LARGE_MESSAGE =
  'The request is larger than the 4 MB Microsoft Graph limit. Send less content or split it across pages.'

export function assertWithinRequestLimit(body: string): string {
  if (Buffer.byteLength(body, 'utf8') > ONENOTE_MAX_REQUEST_BYTES)
    throw new Error(TOO_LARGE_MESSAGE)
  return body
}

function integerParam(
  name: string,
  value: number | string | undefined,
  min: number,
  max = Number.POSITIVE_INFINITY
): string | undefined {
  if (value === undefined || value === null || value === '') return undefined
  const parsed = Number(value)
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
    throw new Error(
      Number.isFinite(max)
        ? `${name} must be a whole number from ${min} to ${max}`
        : `${name} must be a whole number of ${min} or more`
    )
  }
  return `$${name}=${parsed}`
}

/** Returns the query string with its leading `?`; throws on paging values OneNote would refuse. */
export function listQuery(
  paging: { top?: number | string; skip?: number | string },
  ...extra: string[]
): string {
  const parts = [
    ...extra,
    integerParam('top', paging.top, 1, ONENOTE_MAX_PAGE_SIZE),
    integerParam('skip', paging.skip, 0),
  ].filter(Boolean)
  return parts.length > 0 ? `?${parts.join('&')}` : ''
}

interface GraphOneNoteLinks {
  oneNoteWebUrl?: { href?: string }
}

interface GraphNotebook {
  id?: string
  displayName?: string
  isDefault?: boolean
  isShared?: boolean
  userRole?: string
  createdDateTime?: string
  lastModifiedDateTime?: string
  links?: GraphOneNoteLinks
}

interface GraphSection {
  id?: string
  displayName?: string
  isDefault?: boolean
  createdDateTime?: string
  lastModifiedDateTime?: string
  links?: GraphOneNoteLinks
  parentNotebook?: { id?: string; displayName?: string }
}

interface GraphPage {
  id?: string
  title?: string
  createdDateTime?: string
  lastModifiedDateTime?: string
  level?: number
  order?: number
  links?: GraphOneNoteLinks
  parentSection?: { id?: string }
}

export function mapNotebook(notebook: GraphNotebook): OneNoteNotebook {
  return {
    id: notebook.id ?? '',
    displayName: notebook.displayName ?? null,
    isDefault: notebook.isDefault ?? null,
    isShared: notebook.isShared ?? null,
    userRole: notebook.userRole ?? null,
    createdDateTime: notebook.createdDateTime ?? null,
    lastModifiedDateTime: notebook.lastModifiedDateTime ?? null,
    webUrl: notebook.links?.oneNoteWebUrl?.href ?? null,
  }
}

export function mapSection(section: GraphSection): OneNoteSection {
  return {
    id: section.id ?? '',
    displayName: section.displayName ?? null,
    isDefault: section.isDefault ?? null,
    createdDateTime: section.createdDateTime ?? null,
    lastModifiedDateTime: section.lastModifiedDateTime ?? null,
    webUrl: section.links?.oneNoteWebUrl?.href ?? null,
    notebookId: section.parentNotebook?.id ?? null,
    notebookName: section.parentNotebook?.displayName ?? null,
  }
}

export function mapPage(page: GraphPage): OneNotePage {
  return {
    id: page.id ?? '',
    title: page.title ?? null,
    createdDateTime: page.createdDateTime ?? null,
    lastModifiedDateTime: page.lastModifiedDateTime ?? null,
    level: page.level ?? null,
    order: page.order ?? null,
    webUrl: page.links?.oneNoteWebUrl?.href ?? null,
    sectionId: page.parentSection?.id ?? null,
  }
}

export async function readGraphList<T, R>(
  response: Response,
  map: (item: T) => R
): Promise<{ items: R[]; hasMore: boolean }> {
  const data = (await response.json()) as { value?: T[]; '@odata.nextLink'?: string }
  return {
    items: Array.isArray(data.value) ? data.value.map(map) : [],
    hasMore: getGraphNextPageUrl(data) !== undefined,
  }
}

const ONENOTE_ERROR_HINTS: Readonly<Record<string, string>> = {
  '10003': 'OneNote has too many requests in progress for this account. Wait and try again.',
  '10004': 'This OneNote section is password-protected and cannot be read through the API.',
  '10008':
    'A document library holding this notebook has more than 5,000 OneNote items and cannot be queried through the API.',
  '10013':
    'A document library holding this notebook has more than 20,000 OneNote items and cannot be queried through the API.',
  '20117': 'A notebook or section with this name already exists here. Choose another name.',
  '20266':
    'This account has too many sections to list pages across all of them. List pages one section at a time.',
  '30101': "The account's OneDrive storage is full.",
  '30102': 'This OneNote section has reached its maximum size. Create the page in another section.',
}

const THROTTLED_HINT =
  'OneNote is throttling this account (120 requests per minute, 400 per hour, 5 at a time). Wait and try again.'

/**
 * Advice for the OneNote failures a workflow author can act on. Graph's own
 * message is often generic ("Exceeded the maximum number of pages allowed per
 * section" carries no code), so the status decides as well as the code.
 *
 * @see https://learn.microsoft.com/en-us/graph/onenote-error-codes
 */
export function describeOneNoteError(status: number | undefined, code: unknown): string | null {
  if (status === 507) {
    return 'This OneNote section is full. Create the page in another section.'
  }
  if (status === 413) return TOO_LARGE_MESSAGE
  if (status === 429 || code === '20166') return THROTTLED_HINT
  return typeof code === 'string' ? (ONENOTE_ERROR_HINTS[code] ?? null) : null
}

const ONENOTE_LINK_OUTPUT = {
  type: 'string',
  description: 'Link that opens the item in OneNote on the web',
  optional: true,
} as const satisfies OutputProperty

export const NOTEBOOK_OUTPUT_PROPERTIES = {
  id: { type: 'string', description: 'Notebook ID' },
  displayName: { type: 'string', description: 'Notebook name', optional: true },
  isDefault: {
    type: 'boolean',
    description: "Whether this is the user's default notebook",
    optional: true,
  },
  isShared: {
    type: 'boolean',
    description: 'Whether the notebook is shared with other people',
    optional: true,
  },
  userRole: {
    type: 'string',
    description: "The user's role on the notebook: Owner, Contributor, Reader, or None",
    optional: true,
  },
  createdDateTime: { type: 'string', description: 'When the notebook was created', optional: true },
  lastModifiedDateTime: {
    type: 'string',
    description: 'When the notebook was last changed',
    optional: true,
  },
  webUrl: ONENOTE_LINK_OUTPUT,
} as const satisfies Record<string, OutputProperty>

export const SECTION_OUTPUT_PROPERTIES = {
  id: { type: 'string', description: 'Section ID' },
  displayName: { type: 'string', description: 'Section name', optional: true },
  isDefault: {
    type: 'boolean',
    description: "Whether this is the user's default section",
    optional: true,
  },
  createdDateTime: { type: 'string', description: 'When the section was created', optional: true },
  lastModifiedDateTime: {
    type: 'string',
    description: 'When the section was last changed',
    optional: true,
  },
  webUrl: ONENOTE_LINK_OUTPUT,
  notebookId: { type: 'string', description: 'ID of the notebook it belongs to', optional: true },
  notebookName: {
    type: 'string',
    description: 'Name of the notebook it belongs to',
    optional: true,
  },
} as const satisfies Record<string, OutputProperty>

export const PAGE_OUTPUT_PROPERTIES = {
  id: { type: 'string', description: 'Page ID' },
  title: { type: 'string', description: 'Page title', optional: true },
  createdDateTime: { type: 'string', description: 'When the page was created', optional: true },
  lastModifiedDateTime: {
    type: 'string',
    description: 'When the page was last changed',
    optional: true,
  },
  level: { type: 'number', description: 'Indent level of the page in its section', optional: true },
  order: { type: 'number', description: 'Position of the page in its section', optional: true },
  webUrl: ONENOTE_LINK_OUTPUT,
  sectionId: { type: 'string', description: 'ID of the section it belongs to', optional: true },
} as const satisfies Record<string, OutputProperty>
