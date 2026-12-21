import type { EditableFileOwner } from '@/lib/workspace-files/ownership'

/** Parses the ID, optional single owner, and fragment of a sim:file resource reference. */
export function parseSimFileReference(reference: string, defaultOwner?: EditableFileOwner) {
  const match = /^([^?#]+)(?:\?([^#]*))?(#.*)?$/.exec(reference)
  if (!match) return null
  let fileId: string
  try {
    fileId = decodeURIComponent(match[1])
  } catch {
    return null
  }
  if (!/^[A-Za-z0-9_-]+$/.test(fileId)) return null
  let owner = defaultOwner
  if (match[2] !== undefined) {
    const entries = [...new URLSearchParams(match[2])]
    const entry = entries[0]
    if (entries.length !== 1 || !entry) return null
    const [entityType, entityId] = entry
    if (
      (entityType !== 'workspace' && entityType !== 'project') ||
      !/^[A-Za-z0-9_-]+$/.test(entityId)
    ) {
      return null
    }
    owner = { entityType, entityId }
  }
  return { fileId, owner, fragment: match[3] ?? '' }
}

/**
 * Whether a reference that names `named` as its file's owner may point at a file `owner` holds. A
 * workspace named by a reference is where the file was when the reference was written, and a file can
 * move to another workspace, so any workspace may name a workspace's file: the file's row decides
 * which one holds it, never the reference. Project files never move, so a Project must match.
 */
export function mayNameFileOwner(
  owner: EditableFileOwner,
  named: { entityType: string; entityId: string | undefined }
): boolean {
  return (
    owner.entityType === named.entityType &&
    (owner.entityType === 'workspace' || owner.entityId === named.entityId)
  )
}
