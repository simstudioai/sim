import { microsoftGraphUrl } from '@/lib/credentials/microsoft-endpoints'
import type {
  MicrosoftGraphDriveItem,
  MicrosoftGraphIdentitySet,
  OneDriveIdentity,
  OneDriveParentReference,
  OneDrivePermission,
  OneDrivePrincipal,
  OneDriveToolParams,
} from '@/tools/onedrive/types'
import type { OutputProperty, ParameterVisibility } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

/**
 * Base URL of the drive a tool acts on: `/drives/{driveId}` when the caller names a drive (a
 * shared folder's drive or a SharePoint library), otherwise the signed-in user's `/me/drive`.
 *
 * Reaching a drive the user does not own needs `Files.Read.All` or `Files.ReadWrite.All`, which
 * OneDrive requests as optional scopes; connections made before those scopes were added get a 403
 * from Graph and must reconnect.
 *
 * @see https://learn.microsoft.com/en-us/graph/api/resources/drive
 */
export function driveBaseUrl(driveId: string | undefined): string {
  const trimmed = driveId?.trim()
  return trimmed
    ? microsoftGraphUrl(`/v1.0/drives/${safeUrlPathSegment(trimmed, 'driveId')}`)
    : microsoftGraphUrl('/v1.0/me/drive')
}

/** URL of one driveItem, or of the drive root when `itemId` is empty. */
export function driveItemUrl(
  driveId: string | undefined,
  itemId: string | undefined,
  paramName = 'fileId'
): string {
  const trimmed = itemId?.trim()
  return trimmed
    ? `${driveBaseUrl(driveId)}/items/${safeUrlPathSegment(trimmed, paramName)}`
    : `${driveBaseUrl(driveId)}/root`
}

/** Returns an item ID the operation cannot do without, so an empty one never falls back to the root. */
export function requireItemId(itemId: string | undefined): string {
  const trimmed = itemId?.trim()
  if (!trimmed) throw new Error('fileId is required')
  return trimmed
}

/** The optional `driveId` param every item tool accepts. */
export const DRIVE_ID_PARAM: {
  type: 'string'
  required: false
  visibility: ParameterVisibility
  description: string
} = {
  type: 'string',
  required: false,
  visibility: 'user-or-llm',
  description:
    "ID of the drive to use (a shared folder's drive or a SharePoint document library). Leave empty for your own OneDrive. Other people's drives need a connection that granted Files.Read.All (reads) or Files.ReadWrite.All (changes)",
}

/**
 * driveItem properties requested by the list, search, and get-item tools.
 *
 * @see https://learn.microsoft.com/en-us/graph/api/resources/driveitem
 */
export const DRIVE_ITEM_SELECT =
  'id,name,file,folder,webUrl,size,createdDateTime,lastModifiedDateTime,parentReference,createdBy,lastModifiedBy,description,eTag,@microsoft.graph.downloadUrl'

/** Projects a Graph `identitySet` onto its acting identity (user, then application, then device). */
export function toIdentity(
  identitySet: MicrosoftGraphIdentitySet | undefined
): OneDriveIdentity | null {
  const identity = identitySet?.user ?? identitySet?.application ?? identitySet?.device
  if (!identity) return null
  return { id: identity.id ?? null, displayName: identity.displayName ?? null }
}

/** Projects a Graph `itemReference` onto its documented fields. */
export function toParentReference(
  reference: MicrosoftGraphDriveItem['parentReference']
): OneDriveParentReference | null {
  if (!reference) return null
  return {
    id: reference.id ?? null,
    driveId: reference.driveId ?? null,
    driveType: reference.driveType ?? null,
    name: reference.name ?? null,
    path: reference.path ?? null,
    siteId: reference.siteId ?? null,
  }
}

/**
 * driveItem metadata returned alongside the original file fields: folder facet,
 * description, eTag, and the creating and last-modifying identities.
 */
export function driveItemDetails(
  item: Pick<
    MicrosoftGraphDriveItem,
    'folder' | 'description' | 'eTag' | 'createdBy' | 'lastModifiedBy'
  >
) {
  return {
    isFolder: Boolean(item.folder),
    childCount: item.folder?.childCount ?? null,
    description: item.description ?? null,
    eTag: item.eTag ?? null,
    createdBy: toIdentity(item.createdBy),
    lastModifiedBy: toIdentity(item.lastModifiedBy),
  }
}

/** Projects a driveItem onto the file shape the list, search, and get-item tools return. */
export function toOneDriveFile(item: MicrosoftGraphDriveItem) {
  return {
    id: item.id,
    name: item.name,
    mimeType: item.file?.mimeType || (item.folder ? 'application/folder' : 'unknown'),
    webViewLink: item.webUrl,
    webContentLink: item['@microsoft.graph.downloadUrl'],
    size: item.size?.toString() || '0',
    createdTime: item.createdDateTime,
    modifiedTime: item.lastModifiedDateTime,
    parents: item.parentReference ? [item.parentReference.id] : [],
    ...driveItemDetails(item),
    parentReference: toParentReference(item.parentReference),
  }
}

/** Tool output properties for a file object returned by {@link toOneDriveFile}. */
export const ONEDRIVE_FILE_OUTPUT_PROPERTIES: Record<string, OutputProperty> = {
  id: { type: 'string', description: 'The drive item ID' },
  name: { type: 'string', description: 'The file or folder name' },
  mimeType: {
    type: 'string',
    description: 'The file MIME type ("application/folder" for folders)',
  },
  webViewLink: { type: 'string', description: 'Browser URL for the item', optional: true },
  webContentLink: {
    type: 'string',
    description: 'Short-lived pre-authenticated download URL (files only)',
    optional: true,
  },
  size: { type: 'string', description: 'Size in bytes', optional: true },
  createdTime: { type: 'string', description: 'ISO 8601 creation time', optional: true },
  modifiedTime: { type: 'string', description: 'ISO 8601 last modification time', optional: true },
  parents: { type: 'array', description: 'Parent folder IDs', optional: true },
  isFolder: { type: 'boolean', description: 'Whether the item is a folder', optional: true },
  childCount: {
    type: 'number',
    description: 'Number of direct children (folders only)',
    optional: true,
    nullable: true,
  },
  description: {
    type: 'string',
    description: 'User-visible description (OneDrive Personal only)',
    optional: true,
    nullable: true,
  },
  eTag: {
    type: 'string',
    description: 'eTag for the item (metadata and content)',
    optional: true,
    nullable: true,
  },
  parentReference: {
    type: 'object',
    description: 'Parent location (id, driveId, driveType, name, path, siteId)',
    optional: true,
    nullable: true,
  },
  createdBy: {
    type: 'object',
    description: 'Identity that created the item (id, displayName)',
    optional: true,
    nullable: true,
  },
  lastModifiedBy: {
    type: 'object',
    description: 'Identity that last modified the item (id, displayName)',
    optional: true,
    nullable: true,
  },
}

/**
 * Escapes a value for embedding in an OData string literal (e.g. search(q='...')). OData V4
 * escapes a literal single quote by doubling it — encodeURIComponent does not touch `'`, so this
 * must run before URL-encoding.
 */
export function escapeODataStringLiteral(value: string): string {
  return value.replace(/'/g, "''")
}

export type ExcelCell = string | number | boolean | null
export type ExcelArrayValues = ExcelCell[][]
export type ExcelObjectValues = Array<Record<string, ExcelCell>>
export type NormalizedExcelValues = ExcelArrayValues | ExcelObjectValues

/**
 * Ensures Excel values are always represented as arrays before hitting downstream tooling.
 * Accepts JSON strings, array-of-arrays, or array-of-objects and normalizes them.
 */
export function normalizeExcelValues(values: unknown): NormalizedExcelValues | undefined {
  if (values === null || values === undefined) {
    return undefined
  }

  if (typeof values === 'string') {
    const trimmed = values.trim()
    if (!trimmed) {
      return undefined
    }

    try {
      const parsed = JSON.parse(trimmed)
      if (!Array.isArray(parsed)) {
        throw new Error('Excel values must be an array of rows or array of objects')
      }
      return parsed as NormalizedExcelValues
    } catch (_error) {
      throw new Error('Invalid JSON format for values')
    }
  }

  if (Array.isArray(values)) {
    return values as NormalizedExcelValues
  }

  throw new Error('Excel values must be an array of rows or array of objects')
}

/**
 * Convenience helper for contexts that expect the narrower ToolParams typing.
 */
export function normalizeExcelValuesForToolParams(
  values: unknown
): OneDriveToolParams['values'] | undefined {
  const normalized = normalizeExcelValues(values)
  return normalized as OneDriveToolParams['values'] | undefined
}

interface MicrosoftGraphSharingIdentity {
  id?: string
  displayName?: string
  email?: string
  loginName?: string
}

/**
 * Graph `sharePointIdentitySet` on a permission: a user, group, SharePoint site user or site group,
 * application, or device.
 */
interface MicrosoftGraphSharingIdentitySet {
  user?: MicrosoftGraphSharingIdentity
  group?: MicrosoftGraphSharingIdentity
  siteUser?: MicrosoftGraphSharingIdentity
  siteGroup?: MicrosoftGraphSharingIdentity
  application?: MicrosoftGraphSharingIdentity
  device?: MicrosoftGraphSharingIdentity
}

/** Graph `permission` resource fields the permission tools read. */
interface MicrosoftGraphPermission {
  id?: string
  roles?: string[]
  link?: { type?: string; scope?: string; webUrl?: string }
  grantedToV2?: MicrosoftGraphSharingIdentitySet
  grantedTo?: MicrosoftGraphSharingIdentitySet
  grantedToIdentitiesV2?: MicrosoftGraphSharingIdentitySet[]
  grantedToIdentities?: MicrosoftGraphSharingIdentitySet[]
  invitation?: { email?: string }
  inheritedFrom?: { id?: string }
  expirationDateTime?: string
  hasPassword?: boolean
  error?: { message?: string }
}

/** Projects an identity set onto its principal, preferring people over groups over apps. */
function toPrincipal(set: MicrosoftGraphSharingIdentitySet | undefined): OneDrivePrincipal | null {
  if (!set) return null
  const kinds = ['user', 'siteUser', 'group', 'siteGroup', 'application', 'device'] as const
  for (const kind of kinds) {
    const identity = set[kind]
    if (!identity) continue
    return {
      kind,
      id: identity.id ?? null,
      displayName: identity.displayName ?? null,
      email: identity.email ?? null,
    }
  }
  return null
}

/**
 * Projects a Graph `permission` (a sharing link, a direct grant, or an invitation). Link
 * permissions list everyone they were shared with in `grantedToIdentitiesV2`. `invite` answers
 * 207 Multi-Status when some recipients fail, and each failed entry carries `error`.
 *
 * @see https://learn.microsoft.com/en-us/graph/api/resources/permission
 */
export function toOneDrivePermission(raw: MicrosoftGraphPermission): OneDrivePermission {
  const grantedTo = toPrincipal(raw.grantedToV2 ?? raw.grantedTo)
  const identities = raw.grantedToIdentitiesV2 ?? raw.grantedToIdentities ?? []
  return {
    id: raw.id ?? '',
    roles: Array.isArray(raw.roles) ? raw.roles : [],
    linkType: raw.link?.type ?? null,
    linkScope: raw.link?.scope ?? null,
    linkWebUrl: raw.link?.webUrl ?? null,
    grantedTo,
    grantedToEmail: grantedTo?.email ?? null,
    grantedToIdentities: identities
      .map(toPrincipal)
      .filter((principal): principal is OneDrivePrincipal => principal !== null),
    invitationEmail: raw.invitation?.email ?? null,
    inheritedFromId: raw.inheritedFrom?.id ?? null,
    expirationDateTime: raw.expirationDateTime ?? null,
    hasPassword: raw.hasPassword ?? null,
    error: raw.error?.message ?? null,
  }
}

/** Tool output properties for a permission returned by {@link toOneDrivePermission}. */
export const ONEDRIVE_PERMISSION_OUTPUT_PROPERTIES: Record<string, OutputProperty> = {
  id: { type: 'string', description: 'Permission ID (use it with Remove Permission)' },
  roles: { type: 'array', description: 'Granted roles (e.g., read, write, owner)' },
  linkType: {
    type: 'string',
    description: 'Sharing link type, for link permissions',
    nullable: true,
  },
  linkScope: {
    type: 'string',
    description: 'Sharing link scope (anonymous, organization, users)',
    nullable: true,
  },
  linkWebUrl: { type: 'string', description: 'Sharing link URL', nullable: true },
  grantedTo: {
    type: 'object',
    description:
      'Principal the permission is granted to (kind: user, siteUser, group, siteGroup, application, or device; id, displayName, email)',
    nullable: true,
  },
  grantedToIdentities: {
    type: 'array',
    description:
      'Everyone a sharing link was shared with, each {kind, id, displayName, email}; empty for direct grants',
  },
  grantedToEmail: {
    type: 'string',
    description: 'Email of the user the permission is granted to',
    nullable: true,
  },
  invitationEmail: {
    type: 'string',
    description: 'Email the sharing invitation was sent to',
    nullable: true,
  },
  inheritedFromId: {
    type: 'string',
    description:
      'ID of the ancestor the permission is inherited from; inherited permissions cannot be removed',
    nullable: true,
  },
  expirationDateTime: {
    type: 'string',
    description: 'When the permission expires',
    nullable: true,
  },
  hasPassword: {
    type: 'boolean',
    description: 'Whether the sharing link has a password',
    nullable: true,
  },
  error: {
    type: 'string',
    description: 'Why this recipient could not be invited, when an invitation partly failed',
    nullable: true,
  },
}
