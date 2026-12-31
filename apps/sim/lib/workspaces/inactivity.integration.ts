/**
 * The workspace's own last-run stamp against real PostgreSQL, through the run-count update every
 * settled run makes: written at most once an hour, and never waited for.
 */
import { db, runOutsideTransactionContext } from '@sim/db'
import { project, user, workflow, workspace } from '@sim/db/schema'
import { generateId } from '@sim/utils/id'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { updateWorkflowRunCounts } from '@/lib/workflows/utils'

const HOUR_MS = 60 * 60 * 1000

const userId = generateId()
const workspaceId = generateId()
const workflowId = generateId()

async function stamp() {
  const [row] = await db
    .select({ lastRunAt: workspace.lastRunAt })
    .from(workspace)
    .where(eq(workspace.id, workspaceId))
  return row?.lastRunAt ?? null
}

async function runCount() {
  const [row] = await db
    .select({ runCount: workflow.runCount })
    .from(workflow)
    .where(eq(workflow.id, workflowId))
  return row?.runCount ?? 0
}

beforeAll(async () => {
  const now = new Date()
  await db.insert(user).values({
    id: userId,
    name: 'Stamp',
    email: `${userId}@workspace-stamp.test`,
    emailVerified: true,
    createdAt: now,
    updatedAt: now,
  })
  await db.insert(project).values({ id: workspaceId, name: 'Stamp', ownerId: userId })
  await db.insert(workspace).values({
    id: workspaceId,
    name: 'Stamp',
    ownerId: userId,
    projectId: workspaceId,
    billedAccountUserId: userId,
  })
  await db.insert(workflow).values({
    id: workflowId,
    userId,
    workspaceId,
    name: 'Stamp',
    lastSynced: now,
    createdAt: now,
    updatedAt: now,
  })
}, 60_000)

afterAll(async () => {
  await db.delete(workspace).where(eq(workspace.id, workspaceId))
  await db.delete(project).where(eq(project.id, workspaceId))
  await db.delete(user).where(eq(user.id, userId))
}, 60_000)

describe("a workspace's last-run stamp", () => {
  it('is written by a settled run at most once an hour', async () => {
    await updateWorkflowRunCounts(workflowId)
    const first = await stamp()
    expect(first).not.toBeNull()

    await updateWorkflowRunCounts(workflowId)
    expect(await stamp()).toEqual(first)

    const twoHoursAgo = new Date(Date.now() - 2 * HOUR_MS)
    await db.update(workspace).set({ lastRunAt: twoHoursAgo }).where(eq(workspace.id, workspaceId))
    await updateWorkflowRunCounts(workflowId)
    expect((await stamp())?.getTime()).toBeGreaterThan(Date.now() - HOUR_MS)
    expect(await runCount()).toBe(3)
  })

  it('skips the stamp rather than wait on a locked workspace row, and still counts the run', async () => {
    const twoHoursAgo = new Date(Date.now() - 2 * HOUR_MS)
    await db.update(workspace).set({ lastRunAt: twoHoursAgo }).where(eq(workspace.id, workspaceId))
    const before = await runCount()

    await db.transaction(async (tx) => {
      await tx
        .select({ id: workspace.id })
        .from(workspace)
        .where(eq(workspace.id, workspaceId))
        .for('update')
      // Another writer holds the row; the run settles on its own connection meanwhile.
      await runOutsideTransactionContext(() => updateWorkflowRunCounts(workflowId))
    })

    expect(await runCount()).toBe(before + 1)
    expect(await stamp()).toEqual(twoHoursAgo)
  })
})
