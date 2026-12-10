import { db } from '@sim/db'
import {
  member,
  organization,
  permissionGroup,
  permissions,
  project,
  workspace,
  workspaceForkBlockMap,
  workspaceForkDependentValue,
  workspaceForkPromoteRun,
  workspaceForkResourceMap,
} from '@sim/db/schema'
import { createDeferred } from '@sim/testing/helpers/deferred'
import { featureFlagsMock } from '@sim/testing/mocks/feature-flags.mock'
import { generateId } from '@sim/utils/id'
import { and, eq, inArray, sql } from 'drizzle-orm'
import { describe, expect, vi } from 'vitest'
import { transferOrganizationOwnership } from '@/lib/billing/organizations/membership'
import {
  addOrganizationProject,
  check,
  fixture,
  registerProjectFoundationHooks,
  request,
  waitUntilBlockedBy,
} from '@/lib/projects/__integration__/foundation.test-helpers'
import { prepareProjectsForAccountDeletion } from '@/lib/projects/account-deletion'
import { getProject } from '@/lib/projects/application'
import {
  lockProject,
  lockWorkspaceProject,
  requireForkProject,
  splitForkProject,
  transferWorkspaceProjects,
} from '@/lib/projects/membership'
import { getAccountDeletionPlan } from '@/lib/users/account-deletion'
import { disableUserResources } from '@/lib/workflows/lifecycle'
import { detachOrganizationWorkspacesTx } from '@/lib/workspaces/organization-workspaces'
import { unlinkForkEdge } from '@/ee/workspace-forking/lib/lineage/unlink'

const isolated = await vi.hoisted(async () => {
  process.env.ADMIN_API_KEY = 'project-fixture-admin-key'
  const { execFileSync } = await import('node:child_process')
  const { fileURLToPath } = await import('node:url')
  const { readTestDatabaseUrl } = await import('@sim/db/testing/test-infrastructure')
  const { generateId } = await import('@sim/utils/id')
  const { default: postgres } = await import('postgres')
  const admin = postgres(readTestDatabaseUrl(), { max: 1 })
  const name = `project_foundation_test_${generateId().replaceAll('-', '')}`
  const url = new URL(readTestDatabaseUrl())
  url.pathname = `/${name}`
  const databaseUrl = url.toString()
  await admin.unsafe(`CREATE DATABASE "${name}"`)
  const client = postgres(databaseUrl, { max: 1, onnotice: () => undefined })
  try {
    await client.unsafe(
      'CREATE EXTENSION vector; CREATE EXTENSION btree_gin; CREATE EXTENSION pg_trgm'
    )
    execFileSync('bun', ['--no-env-file', 'scripts/migrate.ts'], {
      cwd: fileURLToPath(new URL('../../../../../packages/db/', import.meta.url)),
      env: { ...process.env, DATABASE_URL: databaseUrl, MIGRATION_DATABASE_URL: databaseUrl },
      stdio: 'pipe',
      timeout: 120_000,
    })
    process.env.DATABASE_URL = databaseUrl
    return { admin, name, databaseUrl, client }
  } catch (error) {
    await client.end()
    await admin.unsafe(`DROP DATABASE "${name}" WITH (FORCE)`)
    await admin.end()
    throw error
  }
})

vi.mock('@/lib/core/config/feature-flags', () => featureFlagsMock)

registerProjectFoundationHooks(
  isolated,
  'PROJECT_FOUNDATION_OWNERSHIP_REPORT_PATH',
  'project-foundation-ownership.json'
)

describe('Project foundation at the database and application boundary', () => {
  check(
    'disconnect moves descendants to one new Project and preserves restrictions on retry',
    async () => {
      const f = await fixture(true, 3)
      const organizationId = f.organizationId
      if (!organizationId) throw new Error('Missing organization fixture')
      const groupId = generateId()
      await db.insert(permissionGroup).values({
        id: groupId,
        organizationId: organizationId,
        name: 'Restricted',
        createdBy: f.ownerId,
        isDefault: true,
        config: { deniedPartialAccessProjectIssues: [f.projectId] },
      })
      for (const childWorkspaceId of [f.ids[1], f.ids[2]]) {
        await db.insert(workspaceForkResourceMap).values({
          id: generateId(),
          childWorkspaceId,
          resourceType: 'workflow',
          parentResourceId: 'parent-workflow',
          childResourceId: 'child-workflow',
        })
        await db.insert(workspaceForkBlockMap).values({
          id: generateId(),
          childWorkspaceId,
          parentWorkflowId: 'parent-workflow',
          childWorkflowId: 'child-workflow',
          parentBlockId: 'parent-block',
          childBlockId: 'child-block',
        })
        await db.insert(workspaceForkDependentValue).values({
          id: generateId(),
          childWorkspaceId,
          targetWorkflowId: 'child-workflow',
          targetBlockId: 'child-block',
          subBlockKey: 'selection',
          value: 'saved-selection',
        })
        await db.insert(workspaceForkPromoteRun).values({
          id: generateId(),
          childWorkspaceId,
          sourceWorkspaceId: f.ids[0],
          targetWorkspaceId: childWorkspaceId,
          direction: 'pull',
          snapshot: {},
        })
      }
      const edge = { parentWorkspaceId: f.ids[0], childWorkspaceId: f.ids[1] }
      await expect(
        db.transaction(async (tx) => {
          await splitForkProject(tx, f.ids[1])
          throw new Error('Abort compound disconnect')
        })
      ).rejects.toThrow('Abort compound disconnect')
      expect(
        await db
          .select({ projectId: workspace.projectId })
          .from(workspace)
          .where(inArray(workspace.id, f.ids))
      ).toEqual(f.ids.map(() => ({ projectId: f.projectId })))
      expect(await db.select().from(project).where(eq(project.ownerId, f.ownerId))).toHaveLength(1)
      expect(await unlinkForkEdge(edge)).toEqual({ unlinked: true })
      for (const table of [
        workspaceForkResourceMap,
        workspaceForkBlockMap,
        workspaceForkDependentValue,
        workspaceForkPromoteRun,
      ]) {
        const rows = await db
          .select({ childWorkspaceId: table.childWorkspaceId })
          .from(table)
          .where(inArray(table.childWorkspaceId, [f.ids[1], f.ids[2]]))
        expect(rows).toEqual([{ childWorkspaceId: f.ids[2] }])
      }
      const first = await db
        .select({
          projectId: workspace.projectId,
          workspaceId: workspace.id,
        })
        .from(workspace)
        .where(inArray(workspace.id, f.ids))
      const root = first.find((row) => row.workspaceId === f.ids[0])
      const child = first.find((row) => row.workspaceId === f.ids[1])
      const grandchild = first.find((row) => row.workspaceId === f.ids[2])
      if (!root || !child || !grandchild) throw new Error('Missing family membership fixture')
      expect(root.projectId).toBe(f.projectId)
      expect(child.projectId).not.toBe(f.projectId)
      expect(grandchild.projectId).toBe(child.projectId)
      expect(await unlinkForkEdge(edge)).toEqual({ unlinked: false })
      const [group] = await db.select().from(permissionGroup).where(eq(permissionGroup.id, groupId))
      expect(group.config).toEqual({
        deniedPartialAccessProjectIssues: [f.projectId, child.projectId],
      })
      const second = await db
        .select({
          projectId: workspace.projectId,
          workspaceId: workspace.id,
        })
        .from(workspace)
        .where(eq(workspace.id, f.ids[1]))
      expect(second[0].projectId).toBe(child.projectId)
    }
  )

  check(
    'organization moves remove obsolete Project restrictions while preserving unrelated policy',
    async () => {
      const source = await fixture(true, 1)
      const organizationId = source.organizationId
      if (!organizationId) throw new Error('Missing organization fixture')
      const destination = await fixture(true, 1)
      const sibling = await addOrganizationProject(organizationId, source.ownerId)
      const staying = await addOrganizationProject(organizationId, source.ownerId)
      const groupId = generateId()
      await db.insert(permissionGroup).values({
        id: groupId,
        organizationId: organizationId,
        name: 'Source policy',
        createdBy: source.ownerId,
        isDefault: true,
        config: {
          deniedPartialAccessProjectIssues: [
            source.projectId,
            staying.projectId,
            sibling.projectId,
          ],
          hideTablesTab: true,
        },
      })
      const moving = [...source.ids, sibling.workspaceId]
      await db.transaction(async (tx) => {
        await transferWorkspaceProjects(tx, moving, destination.organizationId)
        await tx
          .update(workspace)
          .set({ organizationId: destination.organizationId })
          .where(inArray(workspace.id, moving))
      })
      const [group] = await db.select().from(permissionGroup).where(eq(permissionGroup.id, groupId))
      expect(group.config).toEqual({
        deniedPartialAccessProjectIssues: [staying.projectId],
        hideTablesTab: true,
      })
      const [moved] = await db.select().from(project).where(eq(project.id, source.projectId))
      expect(moved).toMatchObject({
        organizationId: destination.organizationId,
        ownerId: source.ownerId,
      })
    }
  )

  check('organization ownership transfer moves the previous owner’s Projects', async () => {
    const f = await fixture(true, 1)
    if (!f.organizationId) throw new Error('Missing organization fixture')
    await db.insert(member).values({
      id: generateId(),
      organizationId: f.organizationId,
      userId: f.teammateId,
      role: 'member',
      createdAt: new Date(),
    })
    const result = await transferOrganizationOwnership({
      organizationId: f.organizationId,
      currentOwnerUserId: f.ownerId,
      newOwnerUserId: f.teammateId,
    })
    expect(result).toMatchObject({ success: true })
    const [record] = await db.select().from(project).where(eq(project.id, f.projectId))
    expect(record.ownerId).toBe(f.teammateId)
  })

  check(
    'organization deletion preserves Project identity and assigns its former owner explicitly',
    async () => {
      const f = await fixture()
      const organizationId = f.organizationId
      if (!organizationId) throw new Error('Missing organization fixture')
      await db.transaction(async (tx) => {
        await detachOrganizationWorkspacesTx(tx, organizationId)
        await tx.delete(organization).where(eq(organization.id, organizationId))
      })
      const [record] = await db.select().from(project).where(eq(project.id, f.projectId))
      expect(record).toMatchObject({ id: f.projectId, organizationId: null, ownerId: f.ownerId })
      const result = await getProject.execute({
        principal: f.owner,
        input: { projectId: f.projectId },
        request,
      })
      expect(result.project.environments).toHaveLength(2)
      await expect(
        db.transaction((tx) => transferWorkspaceProjects(tx, [f.ids[0]], generateId()))
      ).rejects.toMatchObject({ code: 'conflict' })
    }
  )

  check(
    'account deletion archives a surviving Project losing its last active environment',
    async () => {
      const f = await fixture(false)
      await db
        .delete(permissions)
        .where(and(eq(permissions.entityId, f.ids[0]), eq(permissions.userId, f.teammateId)))
      await db
        .delete(permissions)
        .where(and(eq(permissions.entityId, f.ids[1]), eq(permissions.userId, f.ownerId)))
      await db.insert(permissions).values({
        id: generateId(),
        entityId: f.ids[1],
        entityType: 'workspace',
        userId: f.teammateId,
        permissionType: 'admin',
      })
      await db
        .update(workspace)
        .set({ archivedAt: new Date(), ownerId: f.teammateId, billedAccountUserId: f.teammateId })
        .where(eq(workspace.id, f.ids[1]))
      const plan = await getAccountDeletionPlan(f.ownerId)
      expect(plan.workspacesToDelete.map((row) => row.id)).toEqual([f.ids[0]])
      expect(plan.blockers).toEqual([])
      await db.transaction(async (tx) => {
        expect(await prepareProjectsForAccountDeletion(tx, f.ownerId, [f.ids[0]])).toEqual([])
        await tx.delete(workspace).where(eq(workspace.id, f.ids[0]))
      })
      const [record] = await db.select().from(project).where(eq(project.id, f.projectId))
      expect(record.archivedAt).not.toBeNull()
      expect(record.ownerId).toBe(f.teammateId)
    }
  )

  check(
    'account teardown can choose an organization admin without per-environment grants',
    async () => {
      const f = await fixture()
      if (!f.organizationId) throw new Error('Missing organization fixture')
      await db.insert(member).values({
        id: generateId(),
        organizationId: f.organizationId,
        userId: f.teammateId,
        role: 'admin',
        createdAt: new Date(),
      })
      await db.transaction(async (tx) => {
        expect(await prepareProjectsForAccountDeletion(tx, f.ownerId, [])).toEqual([])
      })
      const [record] = await db.select().from(project).where(eq(project.id, f.projectId))
      expect(record.ownerId).toBe(f.teammateId)
    }
  )

  check(
    'account teardown re-reads Projects created by an unlink while waiting for the old Project',
    async () => {
      const f = await fixture(false)
      const held = createDeferred<number>()
      const release = createDeferred<void>()
      let detachedProjectId: string | null = null
      const unlink = db.transaction(async (tx) => {
        await lockProject(tx, f.projectId)
        const [connection] = await tx.execute<{ pid: number }>(sql`SELECT pg_backend_pid() AS pid`)
        held.resolve(connection.pid)
        await release.promise
        detachedProjectId = await splitForkProject(tx, f.ids[1])
        await tx
          .update(workspace)
          .set({ forkedFromWorkspaceId: null })
          .where(eq(workspace.id, f.ids[1]))
      })
      const blocker = await held.promise
      const deletion = db.transaction(async (tx) => {
        const projectIds = await prepareProjectsForAccountDeletion(tx, f.ownerId, [f.ids[1]])
        expect(projectIds).toHaveLength(1)
        await tx.delete(workspace).where(eq(workspace.id, f.ids[1]))
        await tx.delete(project).where(inArray(project.id, projectIds))
      })
      try {
        await waitUntilBlockedBy(blocker, "lock='project'")
      } finally {
        release.resolve()
        await unlink
      }
      await deletion
      if (!detachedProjectId) throw new Error('Unlink did not create a Project')
      expect(await db.select().from(project).where(eq(project.id, detachedProjectId))).toEqual([])
    }
  )

  check(
    'banning a former owner cannot archive environments transferred while waiting for the Project',
    async () => {
      const f = await fixture(false)
      const held = createDeferred<number>()
      const release = createDeferred<void>()
      const transfer = db.transaction(async (tx) => {
        await lockProject(tx, f.projectId)
        const [connection] = await tx.execute<{ pid: number }>(sql`SELECT pg_backend_pid() AS pid`)
        held.resolve(connection.pid)
        await release.promise
        await tx
          .update(workspace)
          .set({ ownerId: f.teammateId })
          .where(inArray(workspace.id, f.ids))
      })
      const blocker = await held.promise
      const ban = disableUserResources(f.ownerId)
      try {
        await waitUntilBlockedBy(blocker, "lock='project'")
      } finally {
        release.resolve()
        await transfer
      }
      await ban
      const rows = await db.select().from(workspace).where(inArray(workspace.id, f.ids))
      expect(rows.every((row) => row.archivedAt === null && row.ownerId === f.teammateId)).toBe(
        true
      )
      const [record] = await db.select().from(project).where(eq(project.id, f.projectId))
      expect(record.archivedAt).toBeNull()
    }
  )

  for (const [holder, holdProject] of [
    ['file writers', lockWorkspaceProject],
    ['fork creation', requireForkProject],
  ] as const) {
    check(
      `${holder} share the Project lock with sibling environments and still fence a lifecycle holder`,
      async () => {
        const f = await fixture(false)
        const held = createDeferred<number>()
        const release = createDeferred<void>()
        const writer = db.transaction(async (tx) => {
          await holdProject(tx, f.ids[0])
          const [connection] = await tx.execute<{ pid: number }>(
            sql`SELECT pg_backend_pid() AS pid`
          )
          held.resolve(connection.pid)
          await release.promise
        })
        const blocker = await held.promise
        let lifecycle: Promise<void> | undefined
        try {
          const sibling = await db.transaction((tx) => lockWorkspaceProject(tx, f.ids[1]))
          expect(sibling?.id).toBe(f.projectId)
          lifecycle = db.transaction((tx) => lockProject(tx, f.projectId))
          await waitUntilBlockedBy(blocker, "lock='project'")
        } finally {
          release.resolve()
          await writer
        }
        await lifecycle
      }
    )
  }
})
