import { db } from '@sim/db'
import {
  organization,
  permissionGroup,
  permissions,
  project,
  workflow,
  workspace,
} from '@sim/db/schema'
import {
  createSessionPrincipal,
  createWorkspaceApiKeyPrincipal,
} from '@sim/testing/factories/principal.factory'
import { createDeferred } from '@sim/testing/helpers/deferred'
import { featureFlagsMock } from '@sim/testing/mocks/feature-flags.mock'
import { generateId } from '@sim/utils/id'
import { and, eq, inArray, sql } from 'drizzle-orm'
import { NextRequest } from 'next/server'
import { describe, expect, vi } from 'vitest'
import {
  addWorkflow,
  check,
  fixture,
  registerProjectFoundationHooks,
  request,
  waitUntilBlockedBy,
} from '@/lib/projects/__integration__/foundation.test-helpers'
import {
  archiveProject,
  getProject,
  getProjectIssueAccess,
  getWorkspaceProject,
  listProjects,
  renameProject,
} from '@/lib/projects/application'
import { archiveProjectInTransaction } from '@/lib/projects/lifecycle'
import { createProjectRecord } from '@/lib/projects/membership'
import { restoreWorkflow } from '@/lib/workflows/lifecycle'
import { buildNewWorkflowRow } from '@/lib/workflows/persistence/new-workflow-row'
import { archiveWorkspace } from '@/lib/workspaces/lifecycle'
import { POST as importAdminWorkflow } from '@/app/api/v1/admin/workflows/import/route'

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
  'PROJECT_FOUNDATION_ENVIRONMENTS_REPORT_PATH',
  'project-foundation-environments.json'
)

describe('Project foundation at the database and application boundary', () => {
  check(
    "a personal organization's owner gets no inherited admin over another account's environments",
    async () => {
      const f = await fixture(true, 1)
      const organizationId = f.organizationId
      if (!organizationId) throw new Error('Missing organization fixture')
      await db
        .update(organization)
        .set({ kind: 'personal' })
        .where(eq(organization.id, organizationId))
      const forkId = generateId()
      const forkOnlyWorkspaceId = generateId()
      const forkOnlyProjectId = await db.transaction(async (tx) => {
        await tx.insert(workspace).values({
          id: forkId,
          projectId: f.projectId,
          name: "Teammate's fork",
          ownerId: f.teammateId,
          billedAccountUserId: f.teammateId,
          organizationId,
          workspaceMode: 'personal',
          forkedFromWorkspaceId: f.ids[0],
        })
        const id = await createProjectRecord(tx, {
          name: "Teammate's own project",
          organizationId,
          ownerId: f.teammateId,
        })
        await tx.insert(workspace).values({
          id: forkOnlyWorkspaceId,
          projectId: id,
          name: "Teammate's own project",
          ownerId: f.teammateId,
          billedAccountUserId: f.teammateId,
          organizationId,
          workspaceMode: 'personal',
        })
        await tx.insert(permissions).values(
          [forkId, forkOnlyWorkspaceId].map((entityId) => ({
            id: generateId(),
            entityType: 'workspace',
            entityId,
            userId: f.teammateId,
            permissionType: 'admin' as const,
          }))
        )
        return id
      })

      const result = await getProject.execute({
        principal: f.owner,
        input: { projectId: f.projectId },
        request,
      })
      expect(result.project.environments.map((row) => row.id)).toEqual([f.ids[0]])
      expect(result.project.capabilities.administer).toBe(false)
      await expect(
        getWorkspaceProject.execute({
          principal: f.owner,
          input: { workspaceId: forkId },
          request,
        })
      ).rejects.toMatchObject({ code: 'not_found' })
      const listed = await listProjects.execute({
        principal: f.owner,
        input: { limit: 10, organizationId },
        request,
      })
      expect(listed.projects.map((row) => row.id)).toEqual([f.projectId])
      expect(listed.projects.map((row) => row.id)).not.toContain(forkOnlyProjectId)
    }
  )

  check(
    'hides inaccessible environments and denies mismatched scopes and workspace keys',
    async () => {
      const f = await fixture()
      const input = { projectId: f.projectId }
      const result = await getProject.execute({ principal: f.teammate, input, request })
      expect(result.project.environments.map((row) => row.id)).toEqual([f.ids[0]])
      expect(result.project.capabilities).toEqual({ administer: false, issues: true })
      await expect(
        getWorkspaceProject.execute({
          principal: f.teammate,
          input: { workspaceId: f.ids[1] },
          request,
        })
      ).rejects.toMatchObject({ code: 'not_found' })
      await expect(
        getProject.execute({
          principal: f.teammate,
          input: { ...input, organizationId: generateId() },
          request,
        })
      ).rejects.toMatchObject({ code: 'not_found' })
      await expect(
        getProject.execute({
          principal: createSessionPrincipal({ userId: f.outsiderId }),
          input,
          request,
        })
      ).rejects.toMatchObject({ code: 'not_found' })
      await expect(
        getProject.execute({
          principal: createWorkspaceApiKeyPrincipal({ workspaceId: f.ids[0] }),
          input,
          request,
        })
      ).rejects.toThrow('cannot perform operation')
      await expect(
        renameProject.execute({
          principal: f.teammate,
          input: { ...input, name: 'Renamed' },
          request,
        })
      ).rejects.toMatchObject({ code: 'forbidden' })
      const list = await listProjects.execute({
        principal: f.teammate,
        input: { limit: 1 },
        request,
      })
      expect(list.projects.map((row) => row.id)).toEqual([f.projectId])
    }
  )

  check(
    'Issues restriction applies only to partial access and excludes archived environments',
    async () => {
      const f = await fixture()
      const organizationId = f.organizationId
      if (!organizationId) throw new Error('Missing organization fixture')
      const args = { principal: f.teammate, input: { projectId: f.projectId }, request }
      await expect(getProjectIssueAccess.execute(args)).resolves.toEqual({ projectId: f.projectId })
      await db.insert(permissionGroup).values({
        id: generateId(),
        organizationId: organizationId,
        name: 'Default restrictions',
        createdBy: f.ownerId,
        isDefault: true,
        config: { deniedPartialAccessProjectIssues: [f.projectId] },
      })
      await expect(getProjectIssueAccess.execute(args)).rejects.toMatchObject({
        detailCode: 'PERMISSION_GROUP_CAPABILITY_BLOCKED',
      })
      await db.insert(permissions).values({
        id: generateId(),
        userId: f.teammateId,
        entityType: 'workspace',
        entityId: f.ids[1],
        permissionType: 'read',
      })
      await expect(getProjectIssueAccess.execute(args)).resolves.toEqual({ projectId: f.projectId })
      await db
        .delete(permissions)
        .where(and(eq(permissions.userId, f.teammateId), eq(permissions.entityId, f.ids[1])))
      await archiveWorkspace(f.ids[1], request)
      await expect(getProjectIssueAccess.execute(args)).resolves.toEqual({ projectId: f.projectId })
      await expect(
        renameProject.execute({
          ...args,
          input: { ...args.input, name: 'Still requires all admins' },
        })
      ).rejects.toMatchObject({ code: 'forbidden' })
    }
  )

  check(
    'personal ownership does not substitute for access; admins of every environment may rename',
    async () => {
      const f = await fixture(false)
      await db.insert(permissions).values({
        id: generateId(),
        userId: f.teammateId,
        entityType: 'workspace',
        entityId: f.ids[1],
        permissionType: 'admin',
      })
      await expect(
        renameProject.execute({
          principal: f.teammate,
          input: { projectId: f.projectId, name: 'Personal project' },
          request,
        })
      ).resolves.toEqual({ id: f.projectId, name: 'Personal project' })
      await db.delete(permissions).where(eq(permissions.userId, f.ownerId))
      await expect(
        getProject.execute({ principal: f.owner, input: { projectId: f.projectId }, request })
      ).rejects.toMatchObject({ code: 'not_found' })
    }
  )

  check('concurrent removal of every environment archives the Project', async () => {
    const f = await fixture(false)
    const results = await Promise.allSettled(f.ids.map((id) => archiveWorkspace(id, request)))
    expect(results).toMatchObject(f.ids.map(() => ({ status: 'fulfilled' })))
    const rows = await db.select().from(workspace).where(inArray(workspace.id, f.ids))
    expect(rows.map((row) => row.archivedAt)).not.toContain(null)
    const [record] = await db.select().from(project).where(eq(project.id, f.projectId))
    expect(record.archivedAt).not.toBeNull()
    expect(
      results.flatMap((result) =>
        result.status === 'fulfilled' && result.value.archivedProject
          ? [result.value.archivedProject]
          : []
      )
    ).toEqual([{ id: record.id, name: record.name }])
  })

  check('removing one of several environments keeps the Project active', async () => {
    const f = await fixture(false)
    await archiveWorkspace(f.ids[0], request)
    const [record] = await db.select().from(project).where(eq(project.id, f.projectId))
    expect(record.archivedAt).toBeNull()
  })

  check(
    'retrying an environment archive repairs previously unarchived child workflows',
    async () => {
      const f = await fixture(false)
      await archiveWorkspace(f.ids[1], request)
      const workflowId = await addWorkflow(f.ids[1], f.ownerId)
      expect(await archiveWorkspace(f.ids[1], request)).toMatchObject({ archived: false })
      const [row] = await db.select().from(workflow).where(eq(workflow.id, workflowId))
      expect(row.archivedAt).not.toBeNull()
      expect(row.isDeployed).toBe(false)
      expect(row.isPublicApi).toBe(false)
    }
  )

  check(
    'admin import returns not found when a concurrent archive wins the workspace lock',
    async () => {
      const f = await fixture(false, 1)
      const held = createDeferred<number>()
      const release = createDeferred<void>()
      const archive = db.transaction(async (tx) => {
        const [connection] = await tx.execute<{ pid: number }>(sql`SELECT pg_backend_pid() AS pid`)
        await archiveProjectInTransaction(tx, f.projectId)
        held.resolve(connection.pid)
        await release.promise
      })
      const blocker = await held.promise
      const imported = importAdminWorkflow(
        new NextRequest('http://localhost:3000/api/v1/admin/workflows/import', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-admin-key': 'project-fixture-admin-key',
          },
          body: JSON.stringify({
            workspaceId: f.ids[0],
            workflow: { blocks: {}, edges: [], loops: {}, parallels: {} },
          }),
        }),
        {}
      )
      try {
        await waitUntilBlockedBy(blocker, 'for share')
      } finally {
        release.resolve()
        await archive
      }
      expect((await imported).status).toBe(404)
      expect(await db.select().from(workflow).where(eq(workflow.workspaceId, f.ids[0]))).toEqual([])
    }
  )

  check('workflow restore cannot overtake a concurrent Project archive', async () => {
    const f = await fixture()
    const workflowId = await addWorkflow(f.ids[0], f.ownerId)
    await db.update(workflow).set({ archivedAt: new Date() }).where(eq(workflow.id, workflowId))
    const held = createDeferred<number>()
    const release = createDeferred<void>()
    const archive = db.transaction(async (tx) => {
      const [connection] = await tx.execute<{ pid: number }>(sql`SELECT pg_backend_pid() AS pid`)
      await tx.select().from(workflow).where(eq(workflow.id, workflowId)).for('update')
      await archiveProjectInTransaction(tx, f.projectId)
      held.resolve(connection.pid)
      await release.promise
    })
    const blocker = await held.promise
    const restore = restoreWorkflow(workflowId, request).then(
      (result) => result,
      (error: unknown) => error
    )
    try {
      await waitUntilBlockedBy(blocker, 'for share')
    } finally {
      release.resolve()
      await archive
    }
    expect(await restore).toMatchObject({ code: 'not_found' })
    const [row] = await db.select().from(workflow).where(eq(workflow.id, workflowId))
    expect(row.archivedAt).not.toBeNull()
  })

  check(
    'Project archive rolls back as a unit and retries without losing environments',
    async () => {
      const f = await fixture()
      const workflowIds = await Promise.all(f.ids.map((id) => addWorkflow(id, f.ownerId)))
      await expect(
        db.transaction(async (tx) => {
          await archiveProjectInTransaction(tx, f.projectId)
          throw new Error('Abort compound archive')
        })
      ).rejects.toThrow('Abort compound archive')
      const untouched = await db.select().from(workspace).where(inArray(workspace.id, f.ids))
      expect(untouched.map((row) => row.archivedAt)).toEqual([null, null])
      const activeWorkflows = await db
        .select()
        .from(workflow)
        .where(inArray(workflow.id, workflowIds))
      expect(activeWorkflows).toMatchObject(
        workflowIds.map(() => ({ archivedAt: null, isDeployed: true }))
      )
      const args = { principal: f.owner, input: { projectId: f.projectId }, request }
      await archiveProject.execute(args)
      await archiveProject.execute(args)
      await expect(
        db.transaction(async (tx) => {
          const row = await buildNewWorkflowRow(tx, {
            id: generateId(),
            userId: f.ownerId,
            workspaceId: f.ids[0],
            folderId: null,
            name: 'Late workflow',
            description: null,
          })
          await tx.insert(workflow).values(row)
        })
      ).rejects.toMatchObject({ code: 'not_found' })

      const rows = await db.select().from(workspace).where(inArray(workspace.id, f.ids))
      expect(rows.every((row) => row.archivedAt !== null)).toBe(true)
      const workflows = await db.select().from(workflow).where(inArray(workflow.id, workflowIds))
      expect(
        workflows.every((row) => row.archivedAt !== null && !row.isDeployed && !row.isPublicApi)
      ).toBe(true)
      expect(
        await db
          .select({
            projectId: workspace.projectId,
            workspaceId: workspace.id,
          })
          .from(workspace)
          .where(eq(workspace.projectId, f.projectId))
      ).toHaveLength(2)
      await expect(getProjectIssueAccess.execute(args)).rejects.toMatchObject({ code: 'conflict' })
    }
  )
})
