import { project, workspace } from '@sim/db/schema'
import { asc, eq } from 'drizzle-orm'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import type { DbTransaction } from '@/lib/db/types'
import { lockProject } from '@/lib/projects/membership'
import {
  archiveEnvironmentInTransaction,
  DeletionLockSetChangedError,
  type EnvironmentArchiveEffects,
  finishEnvironmentArchive,
  lockPendingWorkspaceInvitations,
} from '@/lib/workspaces/lifecycle'
import {
  recordRetiredWorkspaceDeletionTx,
  type WorkspaceArchiveActor,
} from '@/lib/workspaces/retirement/outcomes'

async function readEnvironmentIds(tx: DbTransaction, projectId: string): Promise<string[]> {
  const rows = await tx
    .select({ id: workspace.id })
    .from(workspace)
    .where(eq(workspace.projectId, projectId))
  return rows.map((row) => row.id)
}

/**
 * Takes the Project for {@link archiveProjectInTransaction}, after the invitation locks of its
 * environments: accepting an invitation takes those before the environment's row. Call it before
 * anything else in the transaction locks the Project or an environment, and only for a caller
 * already known to have access, as others wait for these locks. If an environment was added before
 * the Project was held, its invitation locks would now be taken out of order, so
 * `withDeletionTransaction`, which the caller runs in, starts over.
 */
export async function lockProjectForArchive(tx: DbTransaction, projectId: string): Promise<void> {
  const locked = new Set(await readEnvironmentIds(tx, projectId))
  await lockPendingWorkspaceInvitations(tx, [...locked], 'project')
  await lockProject(tx, projectId)
  const current = await readEnvironmentIds(tx, projectId)
  if (current.some((id) => !locked.has(id)))
    throw new DeletionLockSetChangedError(
      'An environment was added to this project while it was being deleted. Try again.'
    )
}

/**
 * All durable archive state commits together; external notifications follow the commit. Cancels the
 * environments' pending invitations, so the caller first takes {@link lockProjectForArchive}.
 */
export async function archiveProjectInTransaction(
  tx: DbTransaction,
  projectId: string,
  actor: WorkspaceArchiveActor
): Promise<EnvironmentArchiveEffects[]> {
  await lockProject(tx, projectId)
  const [record] = await tx.select().from(project).where(eq(project.id, projectId))
  if (!record) throw new OrchestrationError('not_found', 'Project not found')
  const now = record.archivedAt ?? new Date()
  const environments = await tx
    .select({ id: workspace.id })
    .from(workspace)
    .where(eq(workspace.projectId, projectId))
    .orderBy(asc(workspace.id))
    .for('no key update')
  const effects: EnvironmentArchiveEffects[] = []
  for (const { id } of environments) {
    await recordRetiredWorkspaceDeletionTx(tx, id, actor)
    effects.push(await archiveEnvironmentInTransaction(tx, id, now))
  }
  await tx.update(project).set({ archivedAt: now, updatedAt: now }).where(eq(project.id, projectId))
  return effects
}

export async function finishProjectArchive(
  effects: EnvironmentArchiveEffects[],
  requestId: string
): Promise<void> {
  for (const environment of effects) await finishEnvironmentArchive(environment, requestId)
}
