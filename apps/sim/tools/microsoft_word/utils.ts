import { validatePathSegment } from '@/lib/core/security/input-validation'
import { microsoftGraphUrl } from '@/lib/credentials/microsoft-endpoints'
import { MicrosoftWordInputError } from '@/lib/internal/microsoft-word/errors'
import { GRAPH_ID_PATTERN } from '@/tools/microsoft_excel/utils'
import type {
  MicrosoftWordDocumentMetadata,
  MicrosoftWordGraphDriveItem,
} from '@/tools/microsoft_word/types'
import { toIdentity } from '@/tools/onedrive/utils'
import type { OutputProperty } from '@/tools/types'

/**
 * Output properties of the metadata object every Word document operation returns.
 * Spread it into an inline object (`properties: { ...DOCUMENT_METADATA_PROPERTIES }`):
 * the integration docs generator reads tool files statically and only expands spreads.
 */
export const DOCUMENT_METADATA_PROPERTIES: Record<string, OutputProperty> = {
  documentId: { type: 'string', description: 'The drive item ID of the document' },
  name: { type: 'string', description: 'The document file name', optional: true },
  mimeType: { type: 'string', description: 'The document MIME type', optional: true },
  webViewLink: {
    type: 'string',
    description: 'Browser URL for opening the document',
    optional: true,
  },
  size: { type: 'number', description: 'Document size in bytes', optional: true },
  createdTime: { type: 'string', description: 'ISO 8601 creation time', optional: true },
  modifiedTime: { type: 'string', description: 'ISO 8601 last modification time', optional: true },
  driveId: {
    type: 'string',
    description: 'ID of the drive holding the document (pass as driveId for SharePoint)',
    optional: true,
  },
  parentFolderId: {
    type: 'string',
    description: 'ID of the folder containing the document',
    optional: true,
  },
  createdBy: {
    type: 'object',
    description: 'Identity that created the document (id, displayName)',
    optional: true,
  },
  lastModifiedBy: {
    type: 'object',
    description: 'Identity that last modified the document (id, displayName)',
    optional: true,
  },
}

/** Projects a Graph `driveItem` onto the metadata shape the Word tools return. */
export function toDocumentMetadata(
  item: MicrosoftWordGraphDriveItem,
  fallbackId: string
): MicrosoftWordDocumentMetadata {
  return {
    documentId: item.id ?? fallbackId,
    name: item.name ?? null,
    mimeType: item.file?.mimeType ?? null,
    webViewLink: item.webUrl ?? null,
    size: item.size ?? null,
    createdTime: item.createdDateTime ?? null,
    modifiedTime: item.lastModifiedDateTime ?? null,
    driveId: item.parentReference?.driveId ?? null,
    parentFolderId: item.parentReference?.id ?? null,
    createdBy: toIdentity(item.createdBy),
    lastModifiedBy: toIdentity(item.lastModifiedBy),
  }
}

/**
 * Returns the Graph drive base path for a Word document.
 * With a `driveId` it targets `/drives/{driveId}` (SharePoint or a shared drive);
 * without one it targets `/me/drive` (the signed-in user's OneDrive).
 */
export function getDriveBasePath(driveId?: string): string {
  const trimmed = driveId?.trim()
  if (!trimmed) return microsoftGraphUrl('/v1.0/me/drive')

  const validation = validatePathSegment(trimmed, {
    paramName: 'driveId',
    customPattern: GRAPH_ID_PATTERN,
  })
  if (!validation.isValid) {
    throw new MicrosoftWordInputError(validation.error as string)
  }
  return microsoftGraphUrl(`/v1.0/drives/${trimmed}`)
}

/**
 * Returns the Graph item path for a drive item, validating both identifiers.
 * `itemLabel` names the field in any validation error, so a bad folder id does
 * not surface as a complaint about a document id.
 */
export function getItemBasePath(
  itemId: string,
  driveId?: string,
  itemLabel = 'documentId'
): string {
  const trimmed = itemId?.trim()
  if (!trimmed) {
    throw new MicrosoftWordInputError(`${itemLabel} is required`)
  }

  const validation = validatePathSegment(trimmed, {
    paramName: itemLabel,
    customPattern: GRAPH_ID_PATTERN,
  })
  if (!validation.isValid) {
    throw new MicrosoftWordInputError(validation.error as string)
  }

  return `${getDriveBasePath(driveId)}/items/${trimmed}`
}

/** Returns the Graph item path for a Word document. */
export function getDocumentBasePath(documentId: string, driveId?: string): string {
  return getItemBasePath(documentId, driveId, 'documentId')
}

/** Returns the Graph item path for a folder that holds Word documents. */
export function getFolderBasePath(folderId: string, driveId?: string): string {
  return getItemBasePath(folderId, driveId, 'folderId')
}

/**
 * Ensures a document name ends in `.docx`. Graph derives a drive item's type
 * from its filename, so a missing extension would produce a file Word refuses
 * to open even though its bytes are a valid WordprocessingML package.
 */
export function ensureDocxExtension(name: string): string {
  const trimmed = name.trim()
  if (!trimmed) {
    throw new MicrosoftWordInputError('Document name is required')
  }
  return trimmed.toLowerCase().endsWith('.docx') ? trimmed : `${trimmed}.docx`
}

/**
 * Builds the path-addressed content-upload URL for a new document.
 *
 * `@microsoft.graph.conflictBehavior` is pinned to `rename` because PUT defaults
 * to `replace`, which would let a create silently destroy an existing document
 * that happens to share the name. Renaming never loses data, and the caller
 * learns the name Graph actually used from the returned item.
 *
 * @see https://learn.microsoft.com/en-us/graph/api/resources/driveitem
 */
export function buildCreateUploadUrl(parentPath: string, fileName: string): string {
  return `${parentPath}:/${encodeURIComponent(fileName)}:/content?%40microsoft.graph.conflictBehavior=rename`
}
