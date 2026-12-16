import { permissionGroup, project, workspace } from '@sim/db/schema'
import { getPostgresErrorCode } from '@sim/utils/errors'
import { generateId } from '@sim/utils/id'
import { compareStrings, truncateAtCodePoint } from '@sim/utils/string'
import { and, asc, eq, inArray, isNull, notInArray, type SQL, sql } from 'drizzle-orm'
import {
  type ChangeProjectStoragePayerParams,
  type ChangeWorkspaceStoragePayerParams,
  changeProjectAndWorkspaceStoragePayersInTx,
} from '@/lib/billing/storage/payer-transfer'
import {
  acquireAdvisoryXactLock,
  acquireAdvisoryXactLocks,
  tryAcquireAdvisoryXactLocks,
  withLockTimeout,
} from '@/lib/db/advisory-locks'
import { textArrayLiteral } from '@/lib/db/arrays'
import type { DbTransaction } from '@/lib/db/types'
import { emitWorkspaceOrganizationChangeTx } from '@/lib/organization-webhooks/emit'
import { acquirePermissionGroupOrgLock } from '@/lib/permission-groups/locks'
import { ProjectConflictError } from '@/lib/projects/errors'

const PROJECT_LOCK_TIMEOUT_MS = 5_000

/**
 * Waits in `acquire` are bounded by `timeoutMs` ({@link PROJECT_LOCK_TIMEOUT_MS} unless a caller
 * needs a shorter wait) and a timeout or deadlock becomes a retryable Project conflict. The
 * caller's own `lock_timeout` is restored afterwards, so the bound never leaks into the work done
 * under the locks.
 */
async function withProjectLockTimeout<T>(
  tx: DbTransaction,
  message: string,
  acquire: () => Promise<T>,
  timeoutMs = PROJECT_LOCK_TIMEOUT_MS
): Promise<T> {
  try {
    return await withLockTimeout(tx, timeoutMs, acquire)
  } catch (error) {
    const code = getPostgresErrorCode(error)
    if (code === '55P03' || code === '40P01') throw new ProjectConflictError(message)
    throw error
  }
}

/**
 * The advisory key the Project membership backfill holds exclusively per workspace while it
 * assigns it; writers take it shared. Every holder locks in code-unit order of workspace id
 * (`ORDER BY id COLLATE "C"` in SQL) so the two sides cannot deadlock.
 */
function projectBackfillLockKey(workspaceId: string): string {
  return `project-backfill:${workspaceId}`
}

const BACKFILL_RUNNING = 'Project backfill is running; retry the operation'
const PROJECT_CHANGING = 'Project is changing; retry the operation'

function acquireBackfillWriteLocks(tx: DbTransaction, workspaceIds: string[]) {
  const locks = [...new Set(workspaceIds)]
    .sort(compareStrings)
    .map((id) => ({ key: projectBackfillLockKey(id), shared: true }))
  return acquireAdvisoryXactLocks(tx, 'project_backfill', locks)
}

/** Shared per-environment gate keeps membership absence reads stable during SQL backfill. */
export async function lockProjectBackfillWrites(
  tx: DbTransaction,
  workspaceIds: string[]
): Promise<void> {
  if (!workspaceIds.length) return
  await withProjectLockTimeout(tx, BACKFILL_RUNNING, () =>
    acquireBackfillWriteLocks(tx, workspaceIds)
  )
}

/** Canonical Project mutex; membership and lifecycle writers hold it until commit. */
export async function lockProject(
  tx: DbTransaction,
  projectId: string,
  options: { timeoutMs?: number } = {}
): Promise<void> {
  await withProjectLockTimeout(
    tx,
    PROJECT_CHANGING,
    () => acquireAdvisoryXactLock(tx, 'project', projectLockKey(projectId)),
    options.timeoutMs
  )
}

/**
 * Holds the Project lock SHARED: fences the holder against every exclusive holder (lifecycle,
 * payer transfer, retention, Project storage accounting) without serializing it against other
 * shared holders. A transaction holding it must never later take the same Project exclusively.
 */
export async function lockProjectShared(tx: DbTransaction, projectId: string): Promise<void> {
  await withProjectLockTimeout(tx, PROJECT_CHANGING, () =>
    acquireAdvisoryXactLocks(tx, 'project', [{ key: projectLockKey(projectId), shared: true }])
  )
}

/** Takes several Project mutexes in code-unit id order, the order every multi-lock holder uses. */
export async function lockProjects(tx: DbTransaction, projectIds: string[]): Promise<void> {
  if (!projectIds.length) return
  const locks = [...new Set(projectIds)]
    .sort(compareStrings)
    .map((id) => ({ key: projectLockKey(id), shared: false }))
  await withProjectLockTimeout(tx, PROJECT_CHANGING, () =>
    acquireAdvisoryXactLocks(tx, 'project', locks)
  )
}

function projectLockKey(projectId: string): string {
  return `project:${projectId}`
}

function generatedProjectName(workspaceName: string): string {
  const suffix = ' - Project'
  return `${truncateAtCodePoint(workspaceName.trim() || 'Untitled', 100 - suffix.length, '')}${suffix}`
}

/** Selects `workspaceId` and every fork descendant, archived ones included, as `descendants`. */
function forkSubtree(workspaceId: string): SQL {
  return sql`
    WITH RECURSIVE descendants AS (
      SELECT id, name, owner_id, archived_at, project_id FROM workspace WHERE id = ${workspaceId}
      UNION
      SELECT w.id, w.name, w.owner_id, w.archived_at, w.project_id
      FROM workspace w JOIN descendants d ON w.forked_from_workspace_id = d.id
    )`
}

/** Creates the Project before its first workspace; the caller links both in the same transaction. */
export async function createProjectRecord(
  tx: DbTransaction,
  input: {
    name: string
    organizationId: string | null
    ownerId: string
    projectName?: string
  }
): Promise<string> {
  const id = generateId()
  await tx.insert(project).values({
    id,
    name: input.projectName ?? generatedProjectName(input.name),
    organizationId: input.organizationId,
    ownerId: input.ownerId,
  })
  return id
}

/**
 * Locks and rechecks the workspace’s Project; null means the workspace no longer exists.
 * `shared` lets writers of one Project run together while excluding exclusive holders.
 */
async function lockWorkspaceProjectInMode(tx: DbTransaction, workspaceId: string, shared: boolean) {
  return withProjectLockTimeout(tx, PROJECT_CHANGING, async () => {
    await acquireBackfillWriteLocks(tx, [workspaceId])
    const [membership] = await tx
      .select({ projectId: workspace.projectId })
      .from(workspace)
      .where(eq(workspace.id, workspaceId))
      .limit(1)
    if (!membership) return null
    await acquireAdvisoryXactLocks(tx, 'project', [
      { key: projectLockKey(membership.projectId), shared },
    ])
    const [current] = await tx
      .select({
        project: {
          id: project.id,
          name: project.name,
          ownerId: project.ownerId,
          organizationId: project.organizationId,
          archivedAt: project.archivedAt,
        },
      })
      .from(workspace)
      .innerJoin(project, eq(project.id, workspace.projectId))
      .where(eq(workspace.id, workspaceId))
      .limit(1)
    if (!current || current.project.id !== membership.projectId) {
      throw new ProjectConflictError('Project membership changed; retry the operation')
    }
    return current.project
  })
}

/**
 * Takes the workspace’s Project lock SHARED and rechecks membership; null means the
 * workspace no longer exists. For writers inside one environment (workspace files,
 * shares) and fork creation: it fences them against exclusive Project holders (split,
 * archive, payer transfer, departure handoff, account deletion, retention) without
 * serializing them against each other. A transaction holding it must never later take
 * the same Project exclusively ({@link lockProject}, {@link lockProjects},
 * {@link tryLockProjects}, {@link lockWorkspaceProjectExclusive}): two such holders would
 * each wait on the other's shared hold. Take {@link lockWorkspaceProjectExclusive} up
 * front instead.
 */
export async function lockWorkspaceProject(tx: DbTransaction, workspaceId: string) {
  return lockWorkspaceProjectInMode(tx, workspaceId, true)
}

/**
 * Takes the workspace’s Project lock EXCLUSIVELY and rechecks membership; null means the
 * workspace no longer exists. For callers that move environments between Projects or
 * archive them (split, environment archive), which must exclude every writer and each other.
 * Take it before any shared hold on the same Project in the transaction, never after.
 */
export async function lockWorkspaceProjectExclusive(tx: DbTransaction, workspaceId: string) {
  return lockWorkspaceProjectInMode(tx, workspaceId, false)
}

/**
 * Locks the parent's Project SHARED for a new fork and refuses an archived Project. Adding
 * an environment only needs fencing from the exclusive holders that archive, split, or
 * re-home the Project, so sibling writers need not wait out the fork's content copy.
 */
export async function requireForkProject(tx: DbTransaction, parentWorkspaceId: string) {
  const parent = await lockWorkspaceProject(tx, parentWorkspaceId)
  if (!parent) throw new ProjectConflictError('Source workspace no longer exists')
  if (parent.archivedAt) throw new ProjectConflictError('Cannot fork an archived Project')
  return parent
}

/**
 * Keeps an active Project from outliving its environments: archiving its last active
 * environment archives it too. Returns whether it did. Caller holds the Project lock.
 */
export async function archiveProjectWithLastEnvironment(
  tx: DbTransaction,
  projectId: string,
  workspaceId: string,
  now: Date
): Promise<boolean> {
  const archived = await tx
    .update(project)
    .set({ archivedAt: now, updatedAt: now })
    .where(
      and(
        eq(project.id, projectId),
        isNull(project.archivedAt),
        sql`NOT EXISTS (
          SELECT 1 FROM ${workspace}
          WHERE ${workspace.projectId} = ${projectId}
            AND ${workspace.id} <> ${workspaceId}
            AND ${workspace.archivedAt} IS NULL
        )`
      )
    )
    .returning({ id: project.id })
  return archived.length > 0
}

/**
 * Moves the detached subtree into a new Project and returns its id. Called before
 * clearing the edge, under the existing lineage lock.
 */
export async function splitForkProject(
  tx: DbTransaction,
  workspaceId: string,
  newProjectId = generateId()
): Promise<string> {
  const owner = await lockWorkspaceProjectExclusive(tx, workspaceId)
  if (!owner) throw new ProjectConflictError('Workspace no longer exists')
  if (owner.archivedAt) throw new ProjectConflictError('Cannot disconnect an archived Project')
  const rows = await tx.execute<{
    id: string
    name: string
    owner_id: string
    archived_at: Date | null
    project_id: string
  }>(sql`${forkSubtree(workspaceId)} SELECT * FROM descendants`)
  if (rows.some((row) => row.project_id !== owner.id))
    throw new ProjectConflictError(
      'Fork descendants need Project membership reconciliation before disconnecting'
    )
  const root = rows.find((row) => row.id === workspaceId)
  if (!root || rows.every((row) => row.archived_at))
    throw new ProjectConflictError('A new Project needs an active environment')
  const ids = rows.map((row) => row.id)
  const [remaining] = await tx
    .select({ id: workspace.id })
    .from(workspace)
    .where(
      and(
        eq(workspace.projectId, owner.id),
        isNull(workspace.archivedAt),
        notInArray(workspace.id, ids)
      )
    )
    .limit(1)
  if (!remaining)
    throw new ProjectConflictError(
      'Disconnecting would remove the last active environment from this Project'
    )
  const id = newProjectId
  await tx.insert(project).values({
    id,
    name: generatedProjectName(root.name),
    organizationId: owner.organizationId,
    ownerId: root.owner_id,
  })
  await withProjectLockTimeout(tx, PROJECT_CHANGING, async () => {
    await tx
      .select({ id: workspace.id })
      .from(workspace)
      .where(inArray(workspace.id, ids))
      .orderBy(asc(workspace.id))
      .for('no key update')
    await tx.update(workspace).set({ projectId: id }).where(inArray(workspace.id, ids))
  })
  if (owner.organizationId) {
    await acquirePermissionGroupOrgLock(tx, owner.organizationId)
    await tx.execute(sql`
      UPDATE ${permissionGroup}
      SET config = jsonb_set(config, '{deniedPartialAccessProjectIssues}',
        (config->'deniedPartialAccessProjectIssues') || to_jsonb(${id}::text)), updated_at = now()
      WHERE organization_id = ${owner.organizationId}
        AND config->'deniedPartialAccessProjectIssues' ? ${owner.id}
    `)
  }
  return id
}

/**
 * The workspaces among `workspaceIds` whose Project also holds an environment outside them, which
 * {@link transferWorkspaceProjects} refuses to move without it. A sweep that moves whatever a person
 * owns leaves these where they are instead of failing on them.
 */
export async function findSplitProjectWorkspaceIds(
  tx: DbTransaction,
  workspaceIds: string[]
): Promise<Set<string>> {
  if (!workspaceIds.length) return new Set()
  const selected = new Set(workspaceIds)
  const environments = await tx
    .select({ id: workspace.id, projectId: workspace.projectId })
    .from(workspace)
    .where(
      inArray(
        workspace.projectId,
        tx
          .select({ projectId: workspace.projectId })
          .from(workspace)
          .where(inArray(workspace.id, workspaceIds))
      )
    )
  const splitProjectIds = new Set(
    environments.filter((row) => !selected.has(row.id)).map((row) => row.projectId)
  )
  return new Set(
    environments
      .filter((row) => selected.has(row.id) && splitProjectIds.has(row.projectId))
      .map((row) => row.id)
  )
}

/**
 * Ownership changes include the complete Project; never silently split Project-wide
 * resources. Callers hold the organization mutation lock of every organization the
 * Projects leave, which serializes the permission-group edit with group mutations.
 * A workspace whose organization changes announces its members to both organizations.
 */
export async function transferWorkspaceProjects(
  tx: DbTransaction,
  workspaceIds: string[],
  organizationId: string | null,
  ownerId?: string,
  workspacePayerChanges: ChangeWorkspaceStoragePayerParams[] = []
): Promise<void> {
  if (!workspaceIds.length) return
  await lockProjectBackfillWrites(tx, workspaceIds)
  const owners = await tx
    .selectDistinct({ id: workspace.projectId })
    .from(workspace)
    .where(inArray(workspace.id, workspaceIds))
    .orderBy(asc(workspace.projectId))
  if (!owners.length) return
  const projectIds = owners.map((row) => row.id)
  await tryLockProjects(tx, projectIds)
  const selected = new Set(workspaceIds)
  if (workspacePayerChanges.some((change) => !selected.has(change.workspaceId)))
    throw new Error('Workspace payer changes must belong to the selected Project environments')
  const members = await tx
    .select({ id: workspace.id })
    .from(workspace)
    .where(inArray(workspace.projectId, projectIds))
  if (members.some((row) => !selected.has(row.id))) {
    throw new ProjectConflictError(
      'Move all environments in the Project together, or disconnect the fork first'
    )
  }
  const current = await tx
    .select({ id: project.id, organizationId: project.organizationId, ownerId: project.ownerId })
    .from(project)
    .where(inArray(project.id, projectIds))
  if (current.length !== projectIds.length)
    throw new ProjectConflictError('Project ownership changed; retry')
  const leavingByOrganization = new Map<string, string[]>()
  for (const row of current) {
    if (!row.organizationId || row.organizationId === organizationId) continue
    const leaving = leavingByOrganization.get(row.organizationId)
    if (leaving) leaving.push(row.id)
    else leavingByOrganization.set(row.organizationId, [row.id])
  }
  for (const [previousOrganizationId, leaving] of leavingByOrganization) {
    const ids = textArrayLiteral(leaving)
    await tx.execute(sql`
      UPDATE ${permissionGroup}
      SET config = jsonb_set(config, '{deniedPartialAccessProjectIssues}',
        (config->'deniedPartialAccessProjectIssues') - ${ids}), updated_at = now()
      WHERE organization_id = ${previousOrganizationId}
        AND config->'deniedPartialAccessProjectIssues' ?| ${ids}
    `)
  }
  const projectChanges: ChangeProjectStoragePayerParams[] = current.map((row) => ({
    projectId: row.id,
    organizationId,
    ownerId: ownerId ?? row.ownerId,
    expectedCurrentOwner: { ownerId: row.ownerId, organizationId: row.organizationId },
  }))
  const { workspaces } = await changeProjectAndWorkspaceStoragePayersInTx(tx, {
    projectChanges,
    workspaceChanges: workspacePayerChanges,
  })
  // The payer results follow the order of the changes they were given.
  await emitWorkspaceOrganizationChangeTx(
    tx,
    workspaces.map(({ oldPayer, newPayer }, index) => ({
      workspaceId: workspacePayerChanges[index].workspaceId,
      fromOrganizationId: oldPayer.type === 'organization' ? oldPayer.id : null,
      toOrganizationId: newPayer.type === 'organization' ? newPayer.id : null,
    }))
  )
}

/**
 * Moves the organization Projects `fromUserId` owns to `toUserId`, alongside the
 * workspace ownership change that `workspaceIds` names.
 */
export async function reassignOrganizationProjects(
  tx: DbTransaction,
  input: { organizationId: string; fromUserId: string; toUserId: string; workspaceIds: string[] }
): Promise<void> {
  await lockProjectBackfillWrites(tx, input.workspaceIds)
  const owned = await tx
    .select({ id: project.id })
    .from(project)
    .where(
      and(eq(project.organizationId, input.organizationId), eq(project.ownerId, input.fromUserId))
    )
    .orderBy(asc(project.id))
  if (!owned.length) return
  const ids = owned.map((row) => row.id)
  await tryLockProjects(tx, ids)
  await tx
    .update(project)
    .set({ ownerId: input.toUserId, updatedAt: new Date() })
    .where(
      and(
        inArray(project.id, ids),
        eq(project.organizationId, input.organizationId),
        eq(project.ownerId, input.fromUserId)
      )
    )
}

/**
 * Existing ownership paths can hold workspace rows first; refuse contention instead
 * of inverting locks.
 */
export async function tryLockProjects(tx: DbTransaction, projectIds: string[]): Promise<void> {
  const keys = projectIds.map(projectLockKey)
  if (!(await tryAcquireAdvisoryXactLocks(tx, 'project', keys)))
    throw new ProjectConflictError('Project is changing; retry the ownership change')
}
