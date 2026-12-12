import { db, folder as folderTable, workflow, workspace } from '@sim/db'
import { and, eq, isNull } from 'drizzle-orm'
import {
  type PermissionType,
  permissionSatisfies,
  resolveEffectiveWorkspacePermission,
} from './workspace'

export type ActiveWorkflowRecord = typeof workflow.$inferSelect

export interface ActiveWorkflowContext {
  workflow: ActiveWorkflowRecord
  workspaceId: string
  workspaceOrganizationId: string | null
}

export async function getActiveWorkflowContext(
  workflowId: string
): Promise<ActiveWorkflowContext | null> {
  const rows = await db
    .select({
      workflow,
      workspaceId: workspace.id,
      workspaceOrganizationId: workspace.organizationId,
    })
    .from(workflow)
    .innerJoin(workspace, eq(workflow.workspaceId, workspace.id))
    .where(
      and(eq(workflow.id, workflowId), isNull(workflow.archivedAt), isNull(workspace.archivedAt))
    )
    .limit(1)

  if (rows.length === 0) {
    return null
  }

  return {
    workflow: rows[0].workflow,
    workspaceId: rows[0].workspaceId,
    workspaceOrganizationId: rows[0].workspaceOrganizationId,
  }
}

export async function getActiveWorkflowRecord(
  workflowId: string
): Promise<ActiveWorkflowRecord | null> {
  const context = await getActiveWorkflowContext(workflowId)
  return context?.workflow ?? null
}

type WorkflowRecord = typeof workflow.$inferSelect

export class WorkflowLockedError extends Error {
  readonly status = 423

  constructor(message = 'Workflow is locked') {
    super(message)
    this.name = 'WorkflowLockedError'
  }
}

export class FolderLockedError extends Error {
  readonly status = 423

  constructor(message = 'Folder is locked') {
    super(message)
    this.name = 'FolderLockedError'
  }
}

interface LockStatus {
  locked: boolean
  directLocked: boolean
  inheritedLocked: boolean
  lockedBy: 'workflow' | 'folder' | null
  lockedFolderId: string | null
}

async function getFolderLockStatus(
  folderId: string | null,
  executor: Pick<typeof db, 'select'> = db
): Promise<LockStatus> {
  if (!folderId) {
    return {
      locked: false,
      directLocked: false,
      inheritedLocked: false,
      lockedBy: null,
      lockedFolderId: null,
    }
  }

  let currentFolderId: string | null = folderId
  let isDirect = true
  const visited = new Set<string>()

  while (currentFolderId && !visited.has(currentFolderId)) {
    visited.add(currentFolderId)
    const [folder] = await executor
      .select({
        id: folderTable.id,
        parentId: folderTable.parentId,
        locked: folderTable.locked,
      })
      .from(folderTable)
      .where(
        and(
          eq(folderTable.id, currentFolderId),
          isNull(folderTable.deletedAt),
          eq(folderTable.resourceType, 'workflow')
        )
      )
      .limit(1)

    if (!folder) break
    if (folder.locked) {
      return {
        locked: true,
        directLocked: isDirect,
        inheritedLocked: !isDirect,
        lockedBy: 'folder',
        lockedFolderId: folder.id,
      }
    }

    currentFolderId = folder.parentId
    isDirect = false
  }

  return {
    locked: false,
    directLocked: false,
    inheritedLocked: false,
    lockedBy: null,
    lockedFolderId: null,
  }
}

async function getWorkflowLockStatus(workflowId: string): Promise<LockStatus> {
  const [wf] = await db
    .select({
      locked: workflow.locked,
      folderId: workflow.folderId,
    })
    .from(workflow)
    .where(and(eq(workflow.id, workflowId), isNull(workflow.archivedAt)))
    .limit(1)

  if (!wf) {
    return {
      locked: false,
      directLocked: false,
      inheritedLocked: false,
      lockedBy: null,
      lockedFolderId: null,
    }
  }

  if (wf.locked) {
    return {
      locked: true,
      directLocked: true,
      inheritedLocked: false,
      lockedBy: 'workflow',
      lockedFolderId: null,
    }
  }

  return getFolderLockStatus(wf.folderId)
}

export async function assertWorkflowMutable(workflowId: string): Promise<void> {
  const status = await getWorkflowLockStatus(workflowId)
  if (status.locked) {
    throw new WorkflowLockedError(
      status.lockedBy === 'folder'
        ? 'Workflow is locked by its containing folder'
        : 'Workflow is locked'
    )
  }
}

/**
 * Throws {@link FolderLockedError} when the folder or an ancestor is locked. A caller inside a
 * transaction passes its handle as `executor`, so the ancestry walk reads on the connection the
 * transaction already holds instead of checking a second one out of the pool.
 */
export async function assertFolderMutable(
  folderId: string | null,
  executor: Pick<typeof db, 'select'> = db
): Promise<void> {
  const status = await getFolderLockStatus(folderId, executor)
  if (status.locked) {
    throw new FolderLockedError(
      status.inheritedLocked ? 'Folder is locked by an ancestor folder' : 'Folder is locked'
    )
  }
}

/** A workflow folder's parent and its own lock flag. */
interface FolderLockNode {
  parentId: string | null
  locked: boolean
}

/**
 * A workspace's active workflow folders keyed by id: the rows {@link getFolderLockStatus} reads
 * one level at a time, loaded once so a batch resolves every folder's lock in memory.
 */
export type FolderLockTree = ReadonlyMap<string, FolderLockNode>

/** Builds a {@link FolderLockTree} from active workflow-folder rows a caller already read. */
export function buildFolderLockTree(
  folders: ReadonlyArray<{ id: string } & FolderLockNode>
): FolderLockTree {
  return new Map(
    folders.map((folder) => [folder.id, { parentId: folder.parentId, locked: folder.locked }])
  )
}

/** Reads a workspace's {@link FolderLockTree} in one statement. */
export async function loadFolderLockTree(
  workspaceId: string,
  executor: Pick<typeof db, 'select'> = db
): Promise<FolderLockTree> {
  const folders = await executor
    .select({ id: folderTable.id, parentId: folderTable.parentId, locked: folderTable.locked })
    .from(folderTable)
    .where(
      and(
        eq(folderTable.workspaceId, workspaceId),
        isNull(folderTable.deletedAt),
        eq(folderTable.resourceType, 'workflow')
      )
    )
  return buildFolderLockTree(folders)
}

/** The walk {@link getFolderLockStatus} makes, against a {@link FolderLockTree}. */
function getFolderLockStatusInTree(folderId: string | null, tree: FolderLockTree): LockStatus {
  let currentFolderId = folderId
  let isDirect = true
  const visited = new Set<string>()

  while (currentFolderId && !visited.has(currentFolderId)) {
    visited.add(currentFolderId)
    const folder = tree.get(currentFolderId)
    if (!folder) break
    if (folder.locked) {
      return {
        locked: true,
        directLocked: isDirect,
        inheritedLocked: !isDirect,
        lockedBy: 'folder',
        lockedFolderId: currentFolderId,
      }
    }
    currentFolderId = folder.parentId
    isDirect = false
  }

  return {
    locked: false,
    directLocked: false,
    inheritedLocked: false,
    lockedBy: null,
    lockedFolderId: null,
  }
}

/** {@link assertFolderMutable} against a {@link FolderLockTree}: the same errors, no query. */
export function assertFolderMutableInTree(folderId: string | null, tree: FolderLockTree): void {
  const status = getFolderLockStatusInTree(folderId, tree)
  if (status.locked) {
    throw new FolderLockedError(
      status.inheritedLocked ? 'Folder is locked by an ancestor folder' : 'Folder is locked'
    )
  }
}

/**
 * {@link assertWorkflowMutable} for a workflow row the caller already read, against a
 * {@link FolderLockTree}. An archived workflow is not locked, as there.
 */
export function assertWorkflowMutableInTree(
  current: { locked: boolean; folderId: string | null; archivedAt: Date | null },
  tree: FolderLockTree
): void {
  if (current.archivedAt) return
  if (current.locked) throw new WorkflowLockedError('Workflow is locked')
  if (getFolderLockStatusInTree(current.folderId, tree).locked) {
    throw new WorkflowLockedError('Workflow is locked by its containing folder')
  }
}

export class FolderNotFoundError extends Error {
  readonly status = 400

  constructor(message = 'Target folder not found') {
    super(message)
    this.name = 'FolderNotFoundError'
  }
}

/**
 * Resolves whether a folder may be assigned to a workflow in the given workspace:
 * it must exist, not be archived, and belong to that same workspace. A null/undefined
 * folderId (the workspace root) is always allowed. Guards against cross-workspace
 * folder references when a workflow's `folderId` is set from request input.
 */
export async function isFolderInWorkspace(
  folderId: string | null | undefined,
  workspaceId: string
): Promise<boolean> {
  if (!folderId) return true

  const [folder] = await db
    .select({
      workspaceId: folderTable.workspaceId,
      archivedAt: folderTable.deletedAt,
    })
    .from(folderTable)
    .where(and(eq(folderTable.id, folderId), eq(folderTable.resourceType, 'workflow')))
    .limit(1)

  return Boolean(folder && folder.workspaceId === workspaceId && !folder.archivedAt)
}

/**
 * Throws {@link FolderNotFoundError} (HTTP 400) when `folderId` does not belong to
 * `workspaceId` (or is archived/missing). No-op for a null/undefined folderId.
 */
export async function assertFolderInWorkspace(
  folderId: string | null | undefined,
  workspaceId: string
): Promise<void> {
  if (!(await isFolderInWorkspace(folderId, workspaceId))) {
    throw new FolderNotFoundError()
  }
}

export interface WorkflowWorkspaceAuthorizationResult {
  allowed: boolean
  status: number
  message?: string
  workflow: WorkflowRecord | null
  workspacePermission: PermissionType | null
}

export async function authorizeWorkflowByWorkspacePermission(params: {
  workflowId: string
  userId: string
  action?: 'read' | 'write' | 'admin'
}): Promise<WorkflowWorkspaceAuthorizationResult> {
  const { workflowId, userId, action = 'read' } = params

  const activeContext = await getActiveWorkflowContext(workflowId)
  if (!activeContext) {
    return {
      allowed: false,
      status: 404,
      message: 'Workflow not found',
      workflow: null,
      workspacePermission: null,
    }
  }

  const wf = activeContext.workflow

  if (!wf.workspaceId) {
    return {
      allowed: false,
      status: 403,
      message:
        'This workflow is not attached to a workspace. Personal workflows are deprecated and cannot be accessed.',
      workflow: wf,
      workspacePermission: null,
    }
  }

  const workspacePermission = await resolveEffectiveWorkspacePermission(
    userId,
    wf.workspaceId,
    activeContext.workspaceOrganizationId
  )

  if (!permissionSatisfies(workspacePermission, action)) {
    return {
      allowed: false,
      status: 403,
      message: `Unauthorized: Access denied to ${action} this workflow`,
      workflow: wf,
      workspacePermission,
    }
  }

  return {
    allowed: true,
    status: 200,
    workflow: wf,
    workspacePermission,
  }
}
