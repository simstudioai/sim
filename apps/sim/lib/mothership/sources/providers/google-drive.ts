import { toStringOrNull } from '@sim/utils/coerce'
import { toArray, toRecord } from '@sim/utils/object'
import { versionOf } from '@/lib/mothership/sources/providers/version'
import { GLOBAL_TENANT, type SourceNode, type SourceProvider } from '@/lib/mothership/sources/types'

const PAGE_SIZE = 1000
const DRIVES_PAGE_SIZE = 100
const FIELDS = 'id,name,mimeType,size,trashed,version,modifiedTime,parents,driveId'
/** Where a listing's cursor says it has come to the shared drives. */
const DRIVES = 'drives:'
const MAX_FILE_BYTES = 5 * 1024 * 1024
const FOLDER = 'application/vnd.google-apps.folder'
const TEXT_TYPES = new Set([
  'application/vnd.google-apps.document',
  'application/vnd.google-apps.presentation',
  'text/plain',
  'text/markdown',
])

/** A file id is unique across Google, so people in different domains name the same file alike. */
function fileNode(value: unknown): SourceNode | null {
  const file = toRecord(value)
  const id = toStringOrNull(file.id)
  const mimeType = toStringOrNull(file.mimeType) ?? ''
  if (!id || file.trashed === true) return null
  const document = mimeType !== FOLDER
  if (document && !TEXT_TYPES.has(mimeType)) return null
  if (Number(file.size ?? 0) > MAX_FILE_BYTES) return null
  const [parent] = toArray<string>(file.parents)
  /** What sits at the top of a shared drive has the drive itself for its parent. */
  const isInDrive = parent !== undefined && parent === toStringOrNull(file.driveId)
  return {
    tenant: GLOBAL_TENANT,
    type: document ? 'file' : 'folder',
    externalId: id,
    ...(parent && {
      parent: { type: isInDrive ? 'drive' : 'folder', externalId: parent },
    }),
    name: toStringOrNull(file.name) ?? id,
    version: String(file.version ?? file.modifiedTime ?? 0),
    document,
  }
}

/**
 * Drive shares each file on its own, so each account's listing is the access of every file in it.
 * Kept as places only, its shared drives and folders are listed, and no file.
 */
export const googleDriveSource: SourceProvider = {
  key: 'google-drive',
  name: 'Google Drive',
  credentialProviderId: 'google-drive',
  storage: 'topology',
  tools: ['google_drive_list_drives', 'google_drive_list', 'google_drive_get_content'],
  /** Google allows a person 325,000 quota units a minute, and a call spends up to a few hundred. */
  budgets: [{ scope: 'account', name: 'drive', requestsPerMinute: 120 }],
  documents: ['file'],

  /** What it can see in its own drive and in shared drives, then the shared drives themselves. */
  async list(session, task) {
    if (task.cursor?.startsWith(DRIVES)) {
      const output = await session.call('google_drive_list_drives', {
        pageSize: DRIVES_PAGE_SIZE,
        pageToken: task.cursor.slice(DRIVES.length) || undefined,
      })
      const cursor = toStringOrNull(output.nextPageToken)
      return {
        nodes: toArray(output.drives).flatMap((value) => {
          const drive = toRecord(value)
          const id = toStringOrNull(drive.id)
          const name = toStringOrNull(drive.name) ?? id
          if (!id || !name) return []
          return [
            {
              tenant: GLOBAL_TENANT,
              type: 'drive',
              externalId: id,
              name,
              version: versionOf(name),
              document: false,
            },
          ]
        }),
        ...(cursor && { tasks: [{ cursor: `${DRIVES}${cursor}` }] }),
      }
    }
    const keepsFiles = googleDriveSource.storage === 'content'
    const output = await session.call('google_drive_list', {
      pageSize: PAGE_SIZE,
      fields: FIELDS,
      pageToken: task.cursor,
      ...(!keepsFiles && { mimeType: FOLDER }),
    })
    const cursor = toStringOrNull(output.nextPageToken)
    return {
      nodes: toArray(output.files).flatMap((file) => {
        const node = fileNode(file)
        return node && (keepsFiles || !node.document) ? [node] : []
      }),
      partial: output.incompleteSearch === true,
      tasks: [{ cursor: cursor ?? DRIVES }],
    }
  },

  async read(session, { externalId }) {
    const output = await session.call('google_drive_get_content', {
      fileId: externalId,
      includeRevisions: false,
    })
    const file = toRecord(output.metadata)
    const node = fileNode(file)
    const content = toStringOrNull(output.content)
    if (!node?.document || !content) return null
    const changedAt = toStringOrNull(file.modifiedTime)
    return {
      node,
      content,
      url: toStringOrNull(file.webViewLink) ?? undefined,
      activeAt: new Date(changedAt ?? 0),
    }
  },

  reads: {
    google_drive_get_content: (_params, output) => fileNode(output.metadata),
  },
}
