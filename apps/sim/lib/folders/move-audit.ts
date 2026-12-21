import {
  AuditAction,
  auditChanges,
  AuditResourceType,
  recordAudit,
  recordAuditBatch,
} from '@sim/audit'
import type { FolderResourceType } from '@/lib/api/contracts/folders'

export interface FolderMove {
  id: string
  name: string
  previousParentId: string | null
  parentId: string | null
}

interface FolderAuditActor {
  id: string
  name: string
  email: string
}

/** Records folders dragged into another parent. A reorder that keeps its parent is not a move. */
export function recordFolderMoves(params: {
  workspaceId: string
  resourceType: FolderResourceType
  actor: FolderAuditActor
  moves: readonly FolderMove[]
}): void {
  const { workspaceId, resourceType, actor, moves } = params
  recordAuditBatch(
    moves.map(({ id, name, previousParentId, parentId }) => ({
      workspaceId,
      actorId: actor.id,
      actorName: actor.name,
      actorEmail: actor.email,
      action: AuditAction.FOLDER_MOVED,
      resourceType: AuditResourceType.FOLDER,
      resourceId: id,
      resourceName: name,
      description: `Moved folder "${name}"`,
      metadata: { previousParentId, parentId, folderResourceType: resourceType },
    }))
  )
}

interface AuditedFolder {
  id: string
  name: string
  parentId: string | null
  locked: boolean
}

/** Records one folder's move, rename, lock or unlock. A change of its order alone is not recorded. */
export function recordFolderUpdate(params: {
  workspaceId: string
  resourceType: FolderResourceType
  actor: FolderAuditActor
  before: AuditedFolder
  after: AuditedFolder
}): void {
  const { workspaceId, resourceType, actor, before, after } = params
  const { id, name, parentId } = after
  if (parentId !== before.parentId) {
    const move = { id, name, previousParentId: before.parentId, parentId }
    recordFolderMoves({ workspaceId, resourceType, actor, moves: [move] })
  }
  const changes = auditChanges(
    { name: before.name, locked: before.locked },
    { name, locked: after.locked }
  )
  if (changes.length === 0) return
  recordAudit({
    workspaceId,
    actorId: actor.id,
    actorName: actor.name,
    actorEmail: actor.email,
    action: AuditAction.FOLDER_UPDATED,
    resourceType: AuditResourceType.FOLDER,
    resourceId: id,
    resourceName: name,
    description: `Updated folder "${name}"`,
    metadata: { changes, folderResourceType: resourceType },
  })
}
