import { db } from '@sim/db'
import {
  member,
  organization,
  permissionGroup,
  permissions,
  project,
  workflow,
  workflowBlocks,
  workspace,
} from '@sim/db/schema'
import { createWorkspaceApiKeyPrincipal } from '@sim/testing/factories/principal.factory'
import { featureFlagsMock } from '@sim/testing/mocks/feature-flags.mock'
import { getPostgresErrorCode } from '@sim/utils/errors'
import { generateId } from '@sim/utils/id'
import { and, eq, sql } from 'drizzle-orm'
import { describe, expect, vi } from 'vitest'
import { removeUserFromOrganization } from '@/lib/billing/organizations/membership'
import {
  check,
  fixture,
  registerProjectFoundationHooks,
  request,
  setProjectsEnabled,
} from '@/lib/projects/__integration__/foundation.test-helpers'
import {
  archiveProject,
  createProject,
  getProject,
  getProjectIssueAccess,
  getWorkspaceProject,
  listProjects,
  renameProject,
} from '@/lib/projects/application'
import { createWorkspaceInTransaction } from '@/lib/workspaces/create'
import { archiveWorkspace } from '@/lib/workspaces/lifecycle'
import { detachOrganizationWorkspacesTx } from '@/lib/workspaces/organization-workspaces'
import { getWorkspaceWithOwner } from '@/lib/workspaces/permissions/utils'
import { getWorkspaceCreationPolicy } from '@/lib/workspaces/policy'
import { createFork } from '@/ee/workspace-forking/lib/create-fork'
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
  'PROJECT_FOUNDATION_CREATION_REPORT_PATH',
  'project-foundation-creation.json'
)

describe('Project foundation at the database and application boundary', () => {
  check(
    'application creation, disconnect, organization deletion and archive commit with SQL enforcement',
    async () => {
      const f = await fixture(true, 1)
      const organizationId = f.organizationId
      if (!organizationId) throw new Error('Missing organization fixture')
      const created = await createProject.execute({
        principal: f.owner,
        input: {
          organizationId: f.organizationId,
          name: 'Enforced',
          initialEnvironment: { name: 'Production' },
        },
        request,
      })

      const source = await getWorkspaceWithOwner(created.initialEnvironment.id)
      if (!source) throw new Error('Missing source environment')
      const resolved = await getWorkspaceProject.execute({
        principal: f.owner,
        input: { workspaceId: source.id },
        request,
      })
      expect(resolved.project.id).toBe(created.project.id)
      expect(resolved.project).not.toHaveProperty('organizationScopeKey')
      const fork = await createFork({
        source,
        policy: await getWorkspaceCreationPolicy({ userId: f.ownerId, grants: true }),
        userId: f.ownerId,
        userHoldsGrants: true,
        name: 'Staging',
      })
      const [forkEnvironment] = await db
        .select({ projectId: workspace.projectId })
        .from(workspace)
        .where(eq(workspace.id, fork.workspace.id))
      expect(forkEnvironment.projectId).toBe(created.project.id)

      await unlinkForkEdge({ parentWorkspaceId: source.id, childWorkspaceId: fork.workspace.id })
      const [detached] = await db
        .select({
          projectId: workspace.projectId,
          workspaceId: workspace.id,
        })
        .from(workspace)
        .where(eq(workspace.id, fork.workspace.id))
      expect(detached.projectId).not.toBe(created.project.id)
      await db.transaction(async (tx) => {
        await detachOrganizationWorkspacesTx(tx, organizationId)
        await tx.delete(organization).where(eq(organization.id, organizationId))
      })
      await archiveProject.execute({
        principal: f.owner,
        input: { projectId: created.project.id },
        request,
      })
      const [archived] = await db.select().from(project).where(eq(project.id, created.project.id))
      expect(archived.organizationId).toBeNull()
      expect(archived.archivedAt).not.toBeNull()
      expect(
        await db
          .select()
          .from(workflow)
          .where(and(eq(workflow.workspaceId, source.id), sql`${workflow.archivedAt} IS NULL`))
      ).toHaveLength(0)
    }
  )

  check(
    'workspace creation and fork/disconnect assign column membership while APIs remain disabled',
    async () => {
      setProjectsEnabled(false)
      const f = await fixture(false, 1)
      const source = await db.transaction((tx) =>
        createWorkspaceInTransaction(tx, {
          userId: f.ownerId,
          grants: true,
          name: 'Legacy source',
          organizationId: null,
          observedOrganizationId: null,
          governingPermissionGroupOrganizationId: null,
          workspaceMode: 'personal',
          billedAccountUserId: f.ownerId,
          skipDefaultWorkflow: true,
        })
      )
      const [sourceMembership] = await db
        .select({ projectId: workspace.projectId })
        .from(workspace)
        .where(eq(workspace.id, source.id))
      const parent = await getWorkspaceWithOwner(source.id)
      if (!parent) throw new Error('Missing source fixture')
      const fork = await createFork({
        source: parent,
        policy: await getWorkspaceCreationPolicy({ userId: f.ownerId, grants: true }),
        userId: f.ownerId,
        userHoldsGrants: true,
        name: 'Legacy child',
      })
      const [forkMembership] = await db
        .select({ projectId: workspace.projectId })
        .from(workspace)
        .where(eq(workspace.id, fork.workspace.id))
      expect(forkMembership.projectId).toBe(sourceMembership.projectId)
      await unlinkForkEdge({ parentWorkspaceId: source.id, childWorkspaceId: fork.workspace.id })
      const [child] = await db.select().from(workspace).where(eq(workspace.id, fork.workspace.id))
      expect(child.forkedFromWorkspaceId).toBeNull()
      expect(child.projectId).not.toBe(sourceMembership.projectId)
      expect(await db.select().from(project).where(eq(project.ownerId, f.ownerId))).toHaveLength(3)
    }
  )

  check(
    'Project operations remain unavailable until API activation with no partial creation',
    async () => {
      const f = await fixture(false, 1)
      setProjectsEnabled(false)
      const input = { projectId: f.projectId }
      const [before] = await db.select().from(project).where(eq(project.id, f.projectId))
      const calls = [
        () =>
          createProject.execute({
            principal: f.owner,
            input: {
              organizationId: null,
              name: 'Blocked',
              initialEnvironment: { name: 'Production' },
            },
            request,
          }),
        () => getProject.execute({ principal: f.owner, input, request }),
        () =>
          getWorkspaceProject.execute({
            principal: f.owner,
            input: { workspaceId: f.ids[0] },
            request,
          }),
        () => listProjects.execute({ principal: f.owner, input: { limit: 10 }, request }),
        () =>
          renameProject.execute({
            principal: f.owner,
            input: { ...input, name: 'Blocked' },
            request,
          }),
        () => archiveProject.execute({ principal: f.owner, input, request }),
        () => getProjectIssueAccess.execute({ principal: f.owner, input, request }),
      ]
      for (const call of calls) await expect(call()).rejects.toMatchObject({ statusCode: 503 })
      expect(
        await db.select().from(workspace).where(eq(workspace.ownerId, f.ownerId))
      ).toHaveLength(1)
      expect(await db.select().from(project).where(eq(project.id, f.projectId))).toEqual([before])
    }
  )

  check('a detached fork keeps its own Project, archived with its only environment', async () => {
    const f = await fixture(false, 1)
    const parent = await getWorkspaceWithOwner(f.ids[0])
    if (!parent) throw new Error('Missing source fixture')
    const fork = await createFork({
      source: parent,
      policy: await getWorkspaceCreationPolicy({ userId: f.ownerId, grants: true }),
      userId: f.ownerId,
      userHoldsGrants: true,
      name: 'Assigned child',
    })
    const [membership] = await db
      .select({ projectId: workspace.projectId, workspaceId: workspace.id })
      .from(workspace)
      .where(eq(workspace.id, fork.workspace.id))
    expect(membership.projectId).toBe(f.projectId)
    await unlinkForkEdge({ parentWorkspaceId: f.ids[0], childWorkspaceId: fork.workspace.id })
    const [detached] = await db
      .select({ projectId: workspace.projectId, workspaceId: workspace.id })
      .from(workspace)
      .where(eq(workspace.id, fork.workspace.id))
    expect(detached.projectId).not.toBe(f.projectId)
    await expect(
      archiveWorkspace(fork.workspace.id, {
        requestId: 'detached-fork-archive',
        actor: { kind: 'system' },
      })
    ).resolves.toMatchObject({ archived: true })
    const [detachedProject] = await db
      .select()
      .from(project)
      .where(eq(project.id, detached.projectId))
    expect(detachedProject.archivedAt).not.toBeNull()
  })

  check(
    'Project creation commits its named first environment and starter workflow in the requested scope',
    async () => {
      for (const personal of [false, true]) {
        const f = await fixture(true, 1)
        const organizationId = personal ? null : f.organizationId
        if (!f.organizationId) throw new Error('Missing organization fixture')
        await db.insert(member).values({
          id: generateId(),
          organizationId: f.organizationId,
          userId: f.teammateId,
          role: 'admin',
          createdAt: new Date(),
        })
        const result = await createProject.execute({
          principal: f.teammate,
          input: {
            organizationId,
            name: 'Customer support',
            initialEnvironment: { name: 'Production' },
          },
          request,
        })
        const [created] = await db.select().from(project).where(eq(project.id, result.project.id))
        expect(created).toMatchObject({
          name: 'Customer support',
          organizationId,
          ownerId: f.teammateId,
        })
        const [env] = await db
          .select()
          .from(workspace)
          .where(eq(workspace.id, result.initialEnvironment.id))
        expect(env).toMatchObject({
          projectId: created.id,
          name: 'Production',
          organizationId,
          ownerId: f.teammateId,
          billedAccountUserId: personal ? f.teammateId : f.ownerId,
        })
        expect(
          await db
            .select({
              projectId: workspace.projectId,
              workspaceId: workspace.id,
            })
            .from(workspace)
            .where(eq(workspace.projectId, created.id))
        ).toEqual([{ projectId: created.id, workspaceId: env.id }])
        const grants = await db.select().from(permissions).where(eq(permissions.entityId, env.id))
        expect(
          grants.map((grant) => ({ userId: grant.userId, permissionType: grant.permissionType }))
        ).toEqual(
          expect.arrayContaining([
            { userId: f.teammateId, permissionType: 'admin' },
            ...(personal ? [] : [{ userId: f.ownerId, permissionType: 'admin' }]),
          ])
        )
        expect(grants).toHaveLength(personal ? 1 : 2)
        const workflows = await db.select().from(workflow).where(eq(workflow.workspaceId, env.id))
        expect(workflows).toHaveLength(1)
        const blocks = await db
          .select()
          .from(workflowBlocks)
          .where(eq(workflowBlocks.workflowId, workflows[0].id))
        expect(blocks.length).toBeGreaterThan(0)
      }
    }
  )

  check(
    'Project creation refuses workspace keys and foreign organizations without creating resources',
    async () => {
      const f = await fixture(true, 1)
      const foreign = await fixture(true, 1)
      const input = {
        organizationId: foreign.organizationId,
        name: 'Forbidden project',
        initialEnvironment: { name: 'Production' },
      }
      await expect(
        createProject.execute({ principal: f.owner, input, request })
      ).rejects.toMatchObject({ code: 'forbidden' })
      await expect(
        createProject.execute({
          principal: createWorkspaceApiKeyPrincipal({ workspaceId: f.ids[0] }),
          input: { ...input, organizationId: f.organizationId },
          request,
        })
      ).rejects.toThrow('cannot perform operation')
      expect(await db.select().from(project).where(eq(project.ownerId, f.ownerId))).toHaveLength(1)
      expect(
        await db.select().from(workspace).where(eq(workspace.ownerId, f.ownerId))
      ).toHaveLength(1)
    }
  )

  check(
    'Project creation cannot bypass the workspace-creation restriction through personal scope',
    async () => {
      const f = await fixture(true, 1)
      if (!f.organizationId) throw new Error('Missing organization fixture')
      await db.insert(permissionGroup).values({
        id: generateId(),
        organizationId: f.organizationId,
        name: 'Creation disabled',
        createdBy: f.ownerId,
        isDefault: true,
        config: { disableWorkspaceCreation: true },
      })
      /** Permission groups govern members only. */
      await db.update(member).set({ role: 'member' }).where(eq(member.userId, f.ownerId))
      for (const organizationId of [f.organizationId, null]) {
        await expect(
          createProject.execute({
            principal: f.owner,
            input: {
              organizationId,
              name: 'Forbidden project',
              initialEnvironment: { name: 'Production' },
            },
            request,
          })
        ).rejects.toMatchObject({ detailCode: 'PERMISSION_GROUP_CAPABILITY_BLOCKED' })
      }
      expect(await db.select().from(project).where(eq(project.ownerId, f.ownerId))).toHaveLength(1)
      expect(
        await db.select().from(workspace).where(eq(workspace.ownerId, f.ownerId))
      ).toHaveLength(1)
    }
  )

  check(
    'A starter-workflow failure rolls back the Project, environment and permissions together',
    async () => {
      const f = await fixture(false, 1)
      const constraint = sql.identifier(`project_create_test_${generateId().replaceAll('-', '')}`)
      const before = await db.select().from(permissions).where(eq(permissions.userId, f.ownerId))
      await db.execute(
        sql`ALTER TABLE ${workflow} ADD CONSTRAINT ${constraint} CHECK (${workflow.userId} <> ${f.ownerId}) NOT VALID`.inlineParams()
      )
      try {
        await expect(
          createProject.execute({
            principal: f.owner,
            input: {
              organizationId: null,
              name: 'Rollback project',
              initialEnvironment: { name: 'Rollback environment' },
            },
            request,
          })
        ).rejects.toSatisfy((error: unknown) => getPostgresErrorCode(error) === '23514')
        expect(await db.select().from(project).where(eq(project.ownerId, f.ownerId))).toHaveLength(
          1
        )
        expect(
          await db.select().from(workspace).where(eq(workspace.ownerId, f.ownerId))
        ).toHaveLength(1)
        expect(
          await db
            .select({ workspaceId: workspace.id })
            .from(workspace)
            .innerJoin(project, eq(project.id, workspace.projectId))
            .where(eq(project.ownerId, f.ownerId))
        ).toEqual([{ workspaceId: f.ids[0] }])
        expect(
          await db.select().from(permissions).where(eq(permissions.userId, f.ownerId))
        ).toEqual(before)
      } finally {
        await db.execute(sql`ALTER TABLE ${workflow} DROP CONSTRAINT ${constraint}`)
      }
    }
  )

  check(
    'a departing organization member transfers Project lifecycle ownership to the org owner',
    async () => {
      const f = await fixture()
      const organizationId = f.organizationId
      if (!organizationId) throw new Error('Missing organization fixture')
      const memberId = generateId()
      await db.insert(member).values({
        id: memberId,
        organizationId: organizationId,
        userId: f.teammateId,
        role: 'member',
        createdAt: new Date(),
      })
      await db.update(project).set({ ownerId: f.teammateId }).where(eq(project.id, f.projectId))
      const result = await removeUserFromOrganization({
        userId: f.teammateId,
        organizationId: organizationId,
        memberId,
        actorUserId: f.ownerId,
        skipBillingLogic: true,
        onError: 'throw',
      })
      expect(result.success).toBe(true)
      const [record] = await db.select().from(project).where(eq(project.id, f.projectId))
      expect(record.ownerId).toBe(f.ownerId)
      expect(record.organizationId).toBe(f.organizationId)
    }
  )
})
