import { toStringOrNull } from '@sim/utils/coerce'
import { toArray, toRecord } from '@sim/utils/object'
import { versionOf } from '@/lib/mothership/sources/providers/version'
import { GLOBAL_TENANT, type SourceNode, type SourceProvider } from '@/lib/mothership/sources/types'

const PAGE_SIZE = 1000
const DRIVES_PAGE_SIZE = 100
const FIELDS = 'id,name,mimeType,trashed,version,modifiedTime,parents,driveId'
/** Where a listing's cursor says it has come to the shared drives. */
const DRIVES = 'drives:'
const FOLDER = 'application/vnd.google-apps.folder'

/** A folder id is unique across Google, so people in different domains name the same one alike. */
function folderNode(value: unknown): SourceNode | null {
  const file = toRecord(value)
  const id = toStringOrNull(file.id)
  if (!id || file.trashed === true || file.mimeType !== FOLDER) return null
  const [parent] = toArray<string>(file.parents)
  /** What sits at the top of a shared drive has the drive itself for its parent. */
  const isInDrive = parent !== undefined && parent === toStringOrNull(file.driveId)
  return {
    tenant: GLOBAL_TENANT,
    type: 'folder',
    externalId: id,
    ...(parent && {
      parent: { type: isInDrive ? 'drive' : 'folder', externalId: parent },
    }),
    name: toStringOrNull(file.name) ?? id,
    version: String(file.version ?? file.modifiedTime ?? 0),
    document: false,
  }
}

/** Kept as places only: its shared drives and folders are listed, and no file. */
export const googleDriveSource: SourceProvider = {
  key: 'google-drive',
  name: 'Google Drive',
  credentialProviderId: 'google-drive',
  storage: 'topology',
  tools: ['google_drive_list_drives', 'google_drive_list'],
  /** Google allows a person 325,000 quota units a minute, and a call spends up to a few hundred. */
  budgets: [{ scope: 'account', name: 'drive', requestsPerMinute: 120 }],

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
    const output = await session.call('google_drive_list', {
      pageSize: PAGE_SIZE,
      fields: FIELDS,
      pageToken: task.cursor,
      mimeType: FOLDER,
    })
    const cursor = toStringOrNull(output.nextPageToken)
    return {
      nodes: toArray(output.files).flatMap((file) => folderNode(file) ?? []),
      partial: output.incompleteSearch === true,
      tasks: [{ cursor: cursor ?? DRIVES }],
    }
  },
}
