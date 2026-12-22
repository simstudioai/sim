import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import type { ResourceDelegatedPrincipal } from '@sim/auth/principal'
import { db } from '@sim/db'
import {
  member,
  organization,
  permissions,
  user,
  userStats,
  workflow,
  workspace,
} from '@sim/db/schema'
import { createSessionPrincipal } from '@sim/testing/factories/principal.factory'
import { featureFlagsMockFns } from '@sim/testing/mocks/feature-flags.mock'
import { getErrorMessage } from '@sim/utils/errors'
import { generateId } from '@sim/utils/id'
import { sql } from 'drizzle-orm'
import type { Sql } from 'postgres'
import { afterAll, beforeEach, expect, it, vi } from 'vitest'
import { createProjectRecord } from '@/lib/projects/membership'

/** Mocks feature flags so only `projects` is on, or every flag is off. */
export function setProjectsEnabled(enabled: boolean) {
  featureFlagsMockFns.mockIsFeatureEnabled.mockImplementation(
    async (flag) => enabled && flag === 'projects'
  )
}

/** Request metadata passed to project use cases. */
export const request = { requestId: 'project-foundation-integration', headers: new Headers() }
const checks: {
  name: string
  status: 'passed' | 'failed'
  durationMs: number
  error?: string
}[] = []

/** Registers `run` as a test and records its name, outcome and duration in the suite's report. */
export function check(name: string, run: () => Promise<void>) {
  it(name, async () => {
    const started = performance.now()
    try {
      await run()
      checks.push({ name, status: 'passed', durationMs: performance.now() - started })
    } catch (error) {
      checks.push({
        name,
        status: 'failed',
        durationMs: performance.now() - started,
        error: getErrorMessage(error),
      })
      throw error
    }
  })
}

/**
 * Builds the Copilot resource-delegated principal discovery runs as for `userId` in `workspaceId`,
 * with the `sim:projects:discovery` audience and a 30-second expiry.
 */
export function discoveryPrincipal(
  userId: string,
  workspaceId: string
): Extract<ResourceDelegatedPrincipal, { serviceId: 'copilot' }> {
  return {
    kind: 'resource_delegated',
    serviceId: 'copilot',
    userIsActing: true,
    subjectUserId: userId,
    delegationId: generateId(),
    audience: 'sim:projects:discovery',
    issuedAt: new Date(),
    expiresAt: new Date(Date.now() + 30_000),
    invocation: { kind: 'workspace', workspaceId },
    scope: { kind: 'project_discovery' },
  }
}

/**
 * Seeds owner, teammate, and outsider users, an optional organization, and a project with `count`
 * chained fork workspaces the owner administers; the teammate administers only the first.
 */
export async function fixture(org = true, count = 2) {
  const ownerId = generateId()
  const teammateId = generateId()
  const outsiderId = generateId()
  const now = new Date()
  for (const id of [ownerId, teammateId, outsiderId]) {
    await db.insert(user).values({
      id,
      email: `${id}@projects.invalid`,
      name: 'Project fixture',
      emailVerified: true,
      createdAt: now,
      updatedAt: now,
    })
  }
  await db
    .insert(userStats)
    .values([ownerId, teammateId, outsiderId].map((userId) => ({ id: generateId(), userId })))
  const organizationId = org ? generateId() : null
  if (organizationId) {
    await db
      .insert(organization)
      .values({ id: organizationId, name: 'Project fixture', slug: organizationId, createdAt: now })
    await db
      .insert(member)
      .values({ id: generateId(), organizationId, userId: ownerId, role: 'owner', createdAt: now })
  }
  const ids = Array.from({ length: count }, () => generateId())
  const projectId = await db.transaction(async (tx) => {
    const id = await createProjectRecord(tx, {
      name: 'Environment 0',
      organizationId,
      ownerId,
    })
    for (const [index, workspaceId] of ids.entries()) {
      await tx.insert(workspace).values({
        id: workspaceId,
        projectId: id,
        name: `Environment ${index}`,
        ownerId,
        billedAccountUserId: ownerId,
        organizationId,
        workspaceMode: organizationId ? 'organization' : 'grandfathered_shared',
        forkedFromWorkspaceId: index ? ids[index - 1] : null,
      })
      await tx.insert(permissions).values({
        id: generateId(),
        entityType: 'workspace',
        entityId: workspaceId,
        userId: ownerId,
        permissionType: 'admin',
      })
    }
    return id
  })
  const owner = createSessionPrincipal({ userId: ownerId })
  const teammate = createSessionPrincipal({ userId: teammateId })
  await db.insert(permissions).values({
    id: generateId(),
    entityType: 'workspace',
    entityId: ids[0],
    userId: teammateId,
    permissionType: 'admin',
  })
  return { ownerId, teammateId, outsiderId, organizationId, projectId, ids, owner, teammate }
}

/**
 * Waits until the operation under test is blocked behind `blockerPid`: a session whose
 * current statement contains `waitingIn` (an advisory lock tag or row-lock clause), or any
 * session without it. Returns that session's pid.
 */
export async function waitUntilBlockedBy(blockerPid: number, waitingIn = ''): Promise<number> {
  return vi.waitFor(
    async () => {
      const [waiting] = await db.execute<{ pid: number }>(sql`
        SELECT pid FROM pg_stat_activity
        WHERE ${blockerPid} = ANY(pg_blocking_pids(pid))
          AND position(${waitingIn.toLowerCase()} in lower(query)) > 0
      `)
      if (!waiting) throw new Error(`Nothing is waiting on backend ${blockerPid}`)
      return waiting.pid
    },
    { timeout: 2000, interval: 10 }
  )
}

/** Adds a second project with one workspace to the organization, owned by `ownerId`. */
export async function addOrganizationProject(organizationId: string, ownerId: string) {
  const workspaceId = generateId()
  const projectId = await db.transaction(async (tx) => {
    const id = await createProjectRecord(tx, {
      name: 'Sibling environment',
      organizationId,
      ownerId,
    })
    await tx.insert(workspace).values({
      id: workspaceId,
      projectId: id,
      name: 'Sibling environment',
      ownerId,
      billedAccountUserId: ownerId,
      organizationId,
      workspaceMode: 'organization',
    })
    return id
  })
  return { workspaceId, projectId }
}

/** Inserts a deployed, public-API workflow in the workspace; returns its id. */
export async function addWorkflow(workspaceId: string, userId: string) {
  const id = generateId()
  const now = new Date()
  await db.insert(workflow).values({
    id,
    workspaceId,
    userId,
    name: 'Scheduled work',
    createdAt: now,
    updatedAt: now,
    lastSynced: now,
    isDeployed: true,
    isPublicApi: true,
  })
  return id
}

/**
 * Registers the per-test constraint check and the after-all report write and isolated database
 * teardown. Each piece names its own report env var and default file so pieces never overwrite
 * each other's report.
 */
export function registerProjectFoundationHooks(
  isolated: { admin: Sql; name: string; client: Sql },
  reportPathEnv: string,
  defaultReportFile: string
) {
  beforeEach(async () => {
    setProjectsEnabled(true)
    const rows =
      await db.execute(sql`SELECT conname, condeferrable, condeferred, convalidated FROM pg_constraint
    WHERE conrelid = 'workspace'::regclass
      AND conname IN ('workspace_project_organization_fk', 'workspace_fork_project_fk')
    ORDER BY conname`)
    expect(rows).toEqual([
      {
        conname: 'workspace_fork_project_fk',
        condeferrable: true,
        condeferred: true,
        convalidated: true,
      },
      {
        conname: 'workspace_project_organization_fk',
        condeferrable: true,
        condeferred: true,
        convalidated: true,
      },
    ])
  })

  afterAll(async () => {
    try {
      const reportPath = process.env[reportPathEnv] ?? resolve(`test-results/${defaultReportFile}`)
      await mkdir(dirname(reportPath), { recursive: true })
      await writeFile(reportPath, JSON.stringify({ checks }, null, 2))
    } finally {
      await db.$client.end({ timeout: 2 })
      await isolated.client.end()
      try {
        await isolated.admin.unsafe(`DROP DATABASE "${isolated.name}" WITH (FORCE)`)
      } finally {
        await isolated.admin.end()
      }
    }
  })
}
