import { db } from '@sim/db'
import {
  permissions,
  user,
  workflow,
  workflowActivityHourly,
  workspace,
  workspaceVisit,
} from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import {
  and,
  count,
  desc,
  eq,
  exists,
  gt,
  gte,
  inArray,
  isNull,
  lt,
  max,
  notExists,
  or,
  type SQL,
  sql,
} from 'drizzle-orm'

const logger = createLogger('WorkspaceInactivity')

/** A workspace nobody has visited or run anything in for this many days is inactive. */
const INACTIVE_WORKSPACE_DAYS = 90

const HOUR_MS = 60 * 60 * 1000
const DAY_MS = 24 * HOUR_MS

/** The start of the window a workspace must show no activity in to be inactive. */
export function inactiveWorkspaceCutoff(now: Date = new Date()): Date {
  return new Date(now.getTime() - INACTIVE_WORKSPACE_DAYS * DAY_MS)
}

/**
 * A visit to the workspace that says someone uses it: by its member, for a member workspace, or by
 * anyone holding an explicit permission on it. Organization admins reach every workspace through
 * their role, so opening one to look at it from the Inactive list does not make it active.
 */
function countedVisit() {
  return or(
    eq(workspaceVisit.userId, workspace.memberUserId),
    exists(
      db
        .select({ id: permissions.id })
        .from(permissions)
        .where(
          and(
            eq(permissions.entityType, 'workspace'),
            eq(permissions.entityId, workspaceVisit.workspaceId),
            eq(permissions.userId, workspaceVisit.userId)
          )
        )
    )
  )
}

/**
 * An inactive workspace: created before `cutoff`, not archived or retired, with no counted visit
 * and no run since. A run is any settled run of any trigger, read from `workspace.last_run_at`
 * (stamped hourly, never erased), `workflow.last_run_at` and the hourly rollup, which between them
 * cover the runs from before the workspace stamp existed. A member workspace its member never
 * opened is left out: it was provisioned for them, not abandoned.
 */
export function isInactiveWorkspace(cutoff: Date): SQL | undefined {
  return and(
    lt(workspace.createdAt, cutoff),
    isNull(workspace.archivedAt),
    isNull(workspace.retiredAt),
    or(isNull(workspace.lastRunAt), lt(workspace.lastRunAt, cutoff)),
    or(
      isNull(workspace.memberUserId),
      exists(
        db
          .select({ userId: workspaceVisit.userId })
          .from(workspaceVisit)
          .where(
            and(
              eq(workspaceVisit.workspaceId, workspace.id),
              eq(workspaceVisit.userId, workspace.memberUserId)
            )
          )
      )
    ),
    notExists(
      db
        .select({ userId: workspaceVisit.userId })
        .from(workspaceVisit)
        .where(
          and(
            eq(workspaceVisit.workspaceId, workspace.id),
            gte(workspaceVisit.visitedAt, cutoff),
            countedVisit()
          )
        )
    ),
    notExists(
      db
        .select({ id: workflow.id })
        .from(workflow)
        .where(and(eq(workflow.workspaceId, workspace.id), gte(workflow.lastRunAt, cutoff)))
    ),
    notExists(
      db
        .select({ workspaceId: workflowActivityHourly.workspaceId })
        .from(workflowActivityHourly)
        .where(
          and(
            eq(workflowActivityHourly.workspaceId, workspace.id),
            // A cell holds its hour's runs, so the hour the cutoff falls in may hold runs after it.
            gte(workflowActivityHourly.bucketStart, new Date(cutoff.getTime() - HOUR_MS)),
            gt(workflowActivityHourly.runs, 0)
          )
        )
    )
  )
}

/** What the Inactive list and the monthly report show about each workspace. */
export interface WorkspaceActivity {
  /** The member a member workspace belongs to, otherwise the workspace owner. */
  owner: { userId: string; name: string } | null
  lastVisitAt: Date | null
  lastRunAt: Date | null
  memberCount: number
  storageBytes: number
  deployedWorkflowCount: number
}

/** Each workspace in `rows` with its activity, for a page of the list at a time. */
export async function withWorkspaceActivity<Row extends { id: string }>(
  rows: readonly Row[]
): Promise<Array<Row & { activity: WorkspaceActivity | null }>> {
  const activity = await readWorkspaceActivity(rows.map((row) => row.id))
  return rows.map((row) => ({ ...row, activity: activity.get(row.id) ?? null }))
}

async function readWorkspaceActivity(
  workspaceIds: readonly string[]
): Promise<Map<string, WorkspaceActivity>> {
  if (workspaceIds.length === 0) return new Map()
  const lastVisitAt = db
    .select({ at: max(workspaceVisit.visitedAt) })
    .from(workspaceVisit)
    .where(and(eq(workspaceVisit.workspaceId, workspace.id), countedVisit()))
  const lastWorkflowRunAt = db
    .select({ at: max(workflow.lastRunAt) })
    .from(workflow)
    .where(eq(workflow.workspaceId, workspace.id))
  const lastRolledUpRunAt = db
    .select({ at: workflowActivityHourly.bucketStart })
    .from(workflowActivityHourly)
    .where(
      and(eq(workflowActivityHourly.workspaceId, workspace.id), gt(workflowActivityHourly.runs, 0))
    )
    .orderBy(desc(workflowActivityHourly.bucketStart))
    .limit(1)
  const memberCount = db
    .select({ total: count() })
    .from(permissions)
    .where(and(eq(permissions.entityType, 'workspace'), eq(permissions.entityId, workspace.id)))
  const deployedWorkflowCount = db
    .select({ total: count() })
    .from(workflow)
    .where(
      and(
        eq(workflow.workspaceId, workspace.id),
        eq(workflow.isDeployed, true),
        isNull(workflow.archivedAt)
      )
    )

  const rows = await db
    .select({
      id: workspace.id,
      storageBytes: workspace.storageUsedBytes,
      ownerId: user.id,
      ownerName: user.name,
      lastVisitAt: sql`(${lastVisitAt})`.mapWith(workspaceVisit.visitedAt),
      lastRunAt:
        sql`greatest(${workspace.lastRunAt}, (${lastWorkflowRunAt}), (${lastRolledUpRunAt}))`.mapWith(
          workflow.lastRunAt
        ),
      memberCount: sql`(${memberCount})`.mapWith(Number),
      deployedWorkflowCount: sql`(${deployedWorkflowCount})`.mapWith(Number),
    })
    .from(workspace)
    .leftJoin(user, eq(user.id, sql`coalesce(${workspace.memberUserId}, ${workspace.ownerId})`))
    .where(inArray(workspace.id, [...workspaceIds]))

  return new Map(
    rows.map((row) => [
      row.id,
      {
        owner:
          row.ownerId !== null && row.ownerName !== null
            ? { userId: row.ownerId, name: row.ownerName }
            : null,
        lastVisitAt: row.lastVisitAt ?? null,
        lastRunAt: row.lastRunAt ?? null,
        memberCount: row.memberCount,
        storageBytes: row.storageBytes,
        deployedWorkflowCount: row.deployedWorkflowCount,
      },
    ])
  )
}

/** How many of the organization's workspaces are inactive, for the monthly report's total. */
export async function countInactiveOrganizationWorkspaces(organizationId: string): Promise<number> {
  const [row] = await db
    .select({ total: count() })
    .from(workspace)
    .where(
      and(
        eq(workspace.organizationId, organizationId),
        isInactiveWorkspace(inactiveWorkspaceCutoff())
      )
    )
  return row?.total ?? 0
}

/**
 * Stamps a settled run on its workspace, at most once an hour: within the hour the update matches
 * no row and takes no lock, and a workspace row locked by another writer is skipped rather than
 * waited for. Never throws, so a run is never failed or held up by it; a stamp it misses is taken
 * by the next run.
 */
export async function stampWorkspaceLastRun(workspaceId: string, now: Date = new Date()) {
  try {
    const due = db
      .select({ id: workspace.id })
      .from(workspace)
      .where(
        and(
          eq(workspace.id, workspaceId),
          or(
            isNull(workspace.lastRunAt),
            lt(workspace.lastRunAt, new Date(now.getTime() - HOUR_MS))
          )
        )
      )
      .for('update', { skipLocked: true })
    await db.update(workspace).set({ lastRunAt: now }).where(inArray(workspace.id, due))
  } catch (error) {
    logger.warn('Failed to stamp the workspace last run', { workspaceId, error })
  }
}
