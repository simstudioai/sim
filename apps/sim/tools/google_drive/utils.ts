import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import type { GoogleDriveCommentReply, GoogleDriveRevision } from '@/tools/google_drive/types'
import type { OutputProperty } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

const logger = createLogger('GoogleDriveToolUtils')

// All available file metadata fields from Google Drive API v3
export const ALL_FILE_FIELDS = [
  // Basic Info
  'id',
  'name',
  'mimeType',
  'kind',
  'description',
  'originalFilename',
  'fullFileExtension',
  'fileExtension',
  // Ownership & Sharing
  'owners',
  'permissions',
  'permissionIds',
  'shared',
  'ownedByMe',
  'writersCanShare',
  'viewersCanCopyContent',
  'copyRequiresWriterPermission',
  'sharingUser',
  // Labels/Tags
  'starred',
  'trashed',
  'explicitlyTrashed',
  'properties',
  'appProperties',
  'folderColorRgb',
  // Timestamps
  'createdTime',
  'modifiedTime',
  'modifiedByMeTime',
  'viewedByMeTime',
  'sharedWithMeTime',
  'trashedTime',
  // User Info
  'lastModifyingUser',
  'trashingUser',
  'viewedByMe',
  'modifiedByMe',
  // Links
  'webViewLink',
  'webContentLink',
  'iconLink',
  'thumbnailLink',
  'exportLinks',
  // Size & Storage
  'size',
  'quotaBytesUsed',
  // Checksums
  'md5Checksum',
  'sha1Checksum',
  'sha256Checksum',
  // Hierarchy & Location
  'parents',
  'spaces',
  'driveId',
  'teamDriveId',
  // Capabilities
  'capabilities',
  // Versions
  'version',
  'headRevisionId',
  // Media Metadata
  'hasThumbnail',
  'thumbnailVersion',
  'imageMediaMetadata',
  'videoMediaMetadata',
  'contentHints',
  // Other
  'isAppAuthorized',
  'contentRestrictions',
  'resourceKey',
  'shortcutDetails',
  'linkShareMetadata',
  'labelInfo',
  'hasAugmentedPermissions',
  'inheritedPermissionsDisabled',
  'downloadRestrictions',
].join(',')

// All revision fields from Google Drive API v3
export const ALL_REVISION_FIELDS = [
  'id',
  'mimeType',
  'modifiedTime',
  'keepForever',
  'published',
  'publishAuto',
  'publishedLink',
  'publishedOutsideDomain',
  'lastModifyingUser',
  'originalFilename',
  'md5Checksum',
  'size',
  'exportLinks',
  'kind',
].join(',')

/** All reply fields requested from the Google Drive API v3. */
const ALL_REPLY_FIELDS = [
  'id',
  'kind',
  'createdTime',
  'modifiedTime',
  'author',
  'htmlContent',
  'content',
  'deleted',
  'action',
].join(',')

/** All comment fields requested from the Google Drive API v3. */
export const ALL_COMMENT_FIELDS = [
  'id',
  'kind',
  'createdTime',
  'modifiedTime',
  'author',
  'htmlContent',
  'content',
  'deleted',
  'resolved',
  'anchor',
  'quotedFileContent',
  `replies(${ALL_REPLY_FIELDS})`,
].join(',')

/**
 * Maximum bytes accepted when exporting a Google Workspace file.
 * Mirrors Google's own 10 MB export ceiling and keeps memory bounded.
 */
export const MAX_EXPORT_BYTES = 10 * 1024 * 1024

/** Maximum bytes read from a JSON metadata side-request made inside a transform. */
export const MAX_METADATA_RESPONSE_BYTES = 10 * 1024 * 1024

export const GOOGLE_WORKSPACE_MIME_TYPES = [
  'application/vnd.google-apps.document', // Google Docs
  'application/vnd.google-apps.spreadsheet', // Google Sheets
  'application/vnd.google-apps.presentation', // Google Slides
  'application/vnd.google-apps.drawing', // Google Drawings
  'application/vnd.google-apps.form', // Google Forms
  'application/vnd.google-apps.script', // Google Apps Scripts
]

export const DEFAULT_EXPORT_FORMATS: Record<string, string> = {
  'application/vnd.google-apps.document': 'text/plain',
  'application/vnd.google-apps.spreadsheet': 'text/csv',
  'application/vnd.google-apps.presentation': 'text/plain',
  'application/vnd.google-apps.drawing': 'image/png',
  'application/vnd.google-apps.form': 'application/zip',
  'application/vnd.google-apps.script': 'application/vnd.google-apps.script+json',
}

/**
 * Valid export formats per Google Workspace file type.
 * See: https://developers.google.com/drive/api/guides/ref-export-formats
 */
export const VALID_EXPORT_FORMATS: Record<string, string[]> = {
  'application/vnd.google-apps.document': [
    'text/plain',
    'text/html',
    'application/pdf',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.oasis.opendocument.text',
    'application/rtf',
    'application/epub+zip',
    'text/markdown',
  ],
  'application/vnd.google-apps.spreadsheet': [
    'text/csv',
    'text/tab-separated-values',
    'application/pdf',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/vnd.oasis.opendocument.spreadsheet',
    'application/zip',
  ],
  'application/vnd.google-apps.presentation': [
    'text/plain',
    'application/pdf',
    'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    'application/vnd.oasis.opendocument.presentation',
    'image/jpeg',
    'image/png',
    'image/svg+xml',
  ],
  'application/vnd.google-apps.drawing': [
    'application/pdf',
    'image/jpeg',
    'image/png',
    'image/svg+xml',
  ],
  'application/vnd.google-apps.form': ['application/zip'],
  'application/vnd.google-apps.script': ['application/vnd.google-apps.script+json'],
}

export const SOURCE_MIME_TYPES: Record<string, string> = {
  'application/vnd.google-apps.document': 'text/plain',
  'application/vnd.google-apps.spreadsheet': 'text/csv',
  'application/vnd.google-apps.presentation': 'application/vnd.ms-powerpoint',
}

export function handleSheetsFormat(input: unknown): {
  csv?: string
  rowCount: number
  columnCount: number
} {
  let workingValue: unknown = input

  if (typeof workingValue === 'string') {
    try {
      workingValue = JSON.parse(workingValue)
    } catch (_error) {
      const csvString = workingValue as string
      return { csv: csvString, rowCount: 0, columnCount: 0 }
    }
  }

  if (!Array.isArray(workingValue)) {
    return { rowCount: 0, columnCount: 0 }
  }

  let table: unknown[] = workingValue

  if (
    table.length > 0 &&
    typeof (table as any)[0] === 'object' &&
    (table as any)[0] !== null &&
    !Array.isArray((table as any)[0])
  ) {
    const allKeys = new Set<string>()
    ;(table as any[]).forEach((obj) => {
      if (obj && typeof obj === 'object') {
        Object.keys(obj).forEach((key) => allKeys.add(key))
      }
    })
    const headers = Array.from(allKeys)
    const rows = (table as any[]).map((obj) => {
      if (!obj || typeof obj !== 'object') {
        return Array(headers.length).fill('')
      }
      return headers.map((key) => {
        const value = (obj as Record<string, unknown>)[key]
        if (value !== null && typeof value === 'object') {
          return JSON.stringify(value)
        }
        return value === undefined ? '' : (value as any)
      })
    })
    table = [headers, ...rows]
  }

  const escapeCell = (cell: unknown): string => {
    if (cell === null || cell === undefined) return ''
    const stringValue = String(cell)
    const mustQuote = /[",\n\r]/.test(stringValue)
    const doubledQuotes = stringValue.replace(/"/g, '""')
    return mustQuote ? `"${doubledQuotes}"` : doubledQuotes
  }

  const rowsAsStrings = (table as unknown[]).map((row) => {
    if (!Array.isArray(row)) {
      return escapeCell(row)
    }
    return row.map((cell) => escapeCell(cell)).join(',')
  })

  const csv = rowsAsStrings.join('\r\n')
  const rowCount = Array.isArray(table) ? (table as any[]).length : 0
  const columnCount =
    Array.isArray(table) && Array.isArray((table as any[])[0]) ? (table as any[])[0].length : 0

  return { csv, rowCount, columnCount }
}

/** `revisions.list` page size: Google's documented maximum. */
const REVISIONS_PAGE_SIZE = 1000

/** Most revisions collected from one file's history. */
const MAX_REVISIONS = 5000

/** Bounds the requests when Drive returns short pages that still carry a `nextPageToken`. */
const MAX_REVISION_PAGES = 20

interface GoogleDriveRevisionsPage {
  revisions?: GoogleDriveRevision[]
  nextPageToken?: string
}

/** Query string for one `revisions.list` page requesting every revision field. */
export function revisionsPageQuery(pageToken?: string): string {
  const query = new URLSearchParams({
    fields: `nextPageToken,revisions(${ALL_REVISION_FIELDS})`,
    pageSize: String(REVISIONS_PAGE_SIZE),
  })
  if (pageToken) query.set('pageToken', pageToken)
  return query.toString()
}

/**
 * Collects a file's revisions by following `nextPageToken`, oldest first as Drive returns
 * them, until {@link MAX_REVISIONS} are collected or {@link MAX_REVISION_PAGES} pages are read.
 * `fetchPage` throws on a failed page:
 * a failed first page rejects, while a failure on a later page returns the revisions already
 * collected. An aborted `signal` always rejects.
 */
export async function collectRevisions(
  fetchPage: (pageToken?: string) => Promise<GoogleDriveRevisionsPage>,
  signal?: AbortSignal
): Promise<GoogleDriveRevision[]> {
  const revisions: GoogleDriveRevision[] = []
  let pageToken: string | undefined
  for (let page = 0; page < MAX_REVISION_PAGES; page++) {
    signal?.throwIfAborted()
    let data: GoogleDriveRevisionsPage
    try {
      data = await fetchPage(pageToken)
    } catch (error) {
      signal?.throwIfAborted()
      if (page === 0) throw error
      logger.warn('Google Drive revisions page failed, returning the revisions already collected', {
        error: getErrorMessage(error),
        page,
        revisionCount: revisions.length,
      })
      break
    }
    revisions.push(...(data.revisions ?? []))
    pageToken = data.nextPageToken
    if (!pageToken || revisions.length >= MAX_REVISIONS) break
  }
  signal?.throwIfAborted()
  return revisions.slice(0, MAX_REVISIONS)
}

/** Fields requested for a shared drive (`drives` resource). */
export const SHARED_DRIVE_FIELDS =
  'id,name,kind,colorRgb,backgroundImageLink,capabilities,themeId,createdTime,hidden,restrictions,orgUnitId'

export const REPLY_OUTPUT_PROPERTIES: Record<string, OutputProperty> = {
  id: { type: 'string', description: 'Reply ID' },
  content: { type: 'string', description: 'Plain text content of the reply' },
  htmlContent: { type: 'string', description: 'HTML-formatted content of the reply' },
  author: { type: 'json', description: 'User who authored the reply' },
  createdTime: { type: 'string', description: 'When the reply was created' },
  modifiedTime: { type: 'string', description: 'When the reply was last modified' },
  deleted: { type: 'boolean', description: 'Whether the reply has been deleted' },
  action: {
    type: 'string',
    description: 'Action the reply performed on its comment (resolve or reopen)',
    optional: true,
  },
}

/**
 * Request and response handling shared by the tools that post a reply to a comment
 * (`replies.create`); each tool supplies its own body.
 */
export const COMMENT_REPLY_REQUEST = {
  url: (params: { fileId: string; commentId: string }) => {
    const url = new URL(
      `https://www.googleapis.com/drive/v3/files/${safeUrlPathSegment(params.fileId, 'fileId')}/comments/${safeUrlPathSegment(params.commentId, 'commentId')}/replies`
    )
    url.searchParams.append('fields', ALL_REPLY_FIELDS)
    return url.toString()
  },
  method: 'POST' as const,
  headers: (params: { accessToken: string }) => ({
    Authorization: `Bearer ${params.accessToken}`,
    'Content-Type': 'application/json',
  }),
}

export async function transformCommentReplyResponse(response: Response) {
  const data = (await response.json()) as GoogleDriveCommentReply
  return {
    success: true,
    output: {
      reply: data,
    },
  }
}

export const SHARED_DRIVE_OUTPUT_PROPERTIES: Record<string, OutputProperty> = {
  id: { type: 'string', description: 'Shared drive ID' },
  name: { type: 'string', description: 'Shared drive name' },
  colorRgb: { type: 'string', description: 'Color of the shared drive as an RGB hex string' },
  backgroundImageLink: { type: 'string', description: 'Link to the background image' },
  capabilities: { type: 'json', description: 'What the current user can do on the shared drive' },
  themeId: { type: 'string', description: 'Theme ID of the shared drive', optional: true },
  createdTime: { type: 'string', description: 'When the shared drive was created' },
  hidden: { type: 'boolean', description: 'Whether the shared drive is hidden from default view' },
  restrictions: { type: 'json', description: 'Restrictions on the shared drive' },
  orgUnitId: {
    type: 'string',
    description: 'Organizational unit of the shared drive (admin access only)',
    optional: true,
  },
}

export const LABEL_OUTPUT_PROPERTIES: Record<string, OutputProperty> = {
  id: { type: 'string', description: 'Label ID' },
  revisionId: { type: 'string', description: 'Revision ID of the label' },
  fields: {
    type: 'json',
    description:
      'Label field values keyed by field ID; each has valueType and one of dateString, integer, selection, text, or user',
  },
}
