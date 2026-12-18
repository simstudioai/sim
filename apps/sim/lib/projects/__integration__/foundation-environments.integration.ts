import { db } from '@sim/db'
import {
  invitation,
  invitationWorkspaceGrant,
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
import type { DbOrTx, DbTransaction } from '@/lib/db/types'
import { acceptInvitation } from '@/lib/invitations/core'
import { acquireInvitationMutationLocks } from '@/lib/invitations/locks'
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
import { requireForkProject } from '@/lib/projects/membership'
import { restoreWorkflow } from '@/lib/workflows/lifecycle'
import { buildNewWorkflowRow } from '@/lib/workflows/persistence/new-workflow-row'
import { archiveWorkspace } from '@/lib/workspaces/lifecycle'
import { MANAGED_WORKSPACE_DELETION_REFUSED } from '@/lib/workspaces/managed'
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

type Fixture = Awaited<ReturnType<typeof fixture>>

/** Gives the fixture's outsider a pending invitation to the environment. */
async function inviteOutsider(f: Fixture, workspaceId: string, executor: DbOrTx = db) {
  const id = generateId()
  const token = generateId()
  const email = `${f.outsiderId}@projects.invalid`
  await executor.insert(invitation).values({
    id,
    kind: 'workspace',
    email,
    inviterId: f.ownerId,
    organizationId: f.organizationId,
    membershipIntent: 'external',
    role: 'member',
    status: 'pending',
    token,
    expiresAt: new Date(Date.now() + 60 * 60 * 1000),
  })
  await executor
    .insert(invitationWorkspaceGrant)
    .values({ id: generateId(), invitationId: id, workspaceId, permission: 'write' })
  return { id, token, email }
}

/** Holds `work` uncommitted until `commit`. `pid` settles with its backend once `work` is done. */
function holdTransaction(work: (tx: DbTransaction) => Promise<unknown>) {
  const held = createDeferred<number>()
  const release = createDeferred<void>()
  const holder = db.transaction(async (tx) => {
    const [connection] = await tx.execute<{ pid: number }>(sql`SELECT pg_backend_pid() AS pid`)
    await work(tx)
    held.resolve(connection.pid)
    await release.promise
  })
  return {
    pid: held.promise,
    commit: async () => {
      release.resolve()
      await holder
    },
  }
}

const holdInvitationKeys = (workspaceIds: string[]) =>
  holdTransaction((tx) => acquireInvitationMutationLocks(tx, { invitationIds: [], workspaceIds }))

/** Invites the outsider under the environment's invitation key, as sending an invitation does. */
const holdSend = (f: Fixture, workspaceId: string) =>
  holdTransaction(async (tx) => {
    await acquireInvitationMutationLocks(tx, { invitationIds: [], workspaceIds: [workspaceId] })
    await inviteOutsider(f, workspaceId, tx)
  })

const removeProject = (f: Fixture, principal = f.owner) =>
  archiveProject.execute({ principal, input: { projectId: f.projectId }, request })

describe('Project foundation at the database and application boundary', () => {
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
      await archiveWorkspace(f.ids[1], { ...request, actor: { kind: 'system' } })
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
    const results = await Promise.allSettled(
      f.ids.map((id) => archiveWorkspace(id, { ...request, actor: { kind: 'system' } }))
    )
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
    await archiveWorkspace(f.ids[0], { ...request, actor: { kind: 'system' } })
    const [record] = await db.select().from(project).where(eq(project.id, f.projectId))
    expect(record.archivedAt).toBeNull()
  })

  check(
    'retrying an environment archive repairs previously unarchived child workflows',
    async () => {
      const f = await fixture(false)
      await archiveWorkspace(f.ids[1], { ...request, actor: { kind: 'system' } })
      const workflowId = await addWorkflow(f.ids[1], f.ownerId)
      expect(
        await archiveWorkspace(f.ids[1], { ...request, actor: { kind: 'system' } })
      ).toMatchObject({ archived: false })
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
        await archiveProjectInTransaction(tx, f.projectId, { kind: 'system' })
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
      await archiveProjectInTransaction(tx, f.projectId, { kind: 'system' })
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
          await archiveProjectInTransaction(tx, f.projectId, { kind: 'system' })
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

  check(
    'deletes a Project while an invitation to one of its environments is accepted',
    async () => {
      const f = await fixture()
      const environmentId = f.ids[1]
      const sent = await inviteOutsider(f, environmentId)

      /** Holds the environment's row, so the deletion and the acceptance queue in that order. */
      const gate = holdTransaction((tx) =>
        tx
          .select({ id: workspace.id })
          .from(workspace)
          .where(eq(workspace.id, environmentId))
          .for('update')
      )
      const gatePid = await gate.pid
      const deletion = removeProject(f)
      let accepting: ReturnType<typeof acceptInvitation> | undefined
      try {
        const deletionPid = await waitUntilBlockedBy(gatePid)
        accepting = acceptInvitation({
          userId: f.outsiderId,
          userEmail: sent.email,
          invitationId: sent.id,
          token: sent.token,
        })
        await waitUntilBlockedBy(deletionPid)
      } finally {
        await gate.commit()
      }

      const [deletionOutcome, acceptingOutcome] = await Promise.allSettled([deletion, accepting])
      expect(deletionOutcome).toEqual({
        status: 'fulfilled',
        value: { id: f.projectId, archived: true },
      })
      expect(acceptingOutcome).toEqual({
        status: 'fulfilled',
        value: { success: false, kind: 'already-processed' },
      })
      const [row] = await db
        .select({ status: invitation.status })
        .from(invitation)
        .where(eq(invitation.id, sent.id))
      expect(row.status).toBe('cancelled')
    }
  )

  check(
    'deletes a Project together with an environment added meanwhile, once its invitations settle',
    async () => {
      const f = await fixture(false, 1)
      const addedId = generateId()
      /** Holds the Project as a fork being created does. */
      const adding = holdTransaction(async (tx) => {
        await requireForkProject(tx, f.ids[0])
        await tx.insert(workspace).values({
          id: addedId,
          projectId: f.projectId,
          name: 'Added environment',
          ownerId: f.ownerId,
          billedAccountUserId: f.ownerId,
          workspaceMode: 'grandfathered_shared',
          forkedFromWorkspaceId: f.ids[0],
        })
        await tx.insert(permissions).values({
          id: generateId(),
          entityType: 'workspace',
          entityId: addedId,
          userId: f.ownerId,
          permissionType: 'admin',
        })
      })
      const invitations = holdInvitationKeys([addedId])
      const addingPid = await adding.pid
      const invitationsPid = await invitations.pid
      const deletion = removeProject(f).catch((error: unknown) => error)
      try {
        await waitUntilBlockedBy(addingPid, "lock='project'")
        await adding.commit()
        await waitUntilBlockedBy(invitationsPid, "lock='invitation_mutation'")
      } finally {
        await adding.commit()
        await invitations.commit()
      }

      expect(await deletion).toEqual({ id: f.projectId, archived: true })
      const rows = await db.select().from(workspace).where(eq(workspace.projectId, f.projectId))
      expect(rows.map((row) => row.archivedAt)).toEqual([expect.any(Date), expect.any(Date)])
    }
  )

  check(
    'deletes a Project someone is invited to meanwhile, cancelling the invitation',
    async () => {
      const f = await fixture()
      const sending = holdSend(f, f.ids[1])
      const sendingPid = await sending.pid
      const deletion = removeProject(f).catch((error: unknown) => error)
      try {
        await waitUntilBlockedBy(sendingPid, "lock='invitation_mutation'")
      } finally {
        await sending.commit()
      }

      expect(await deletion).toEqual({ id: f.projectId, archived: true })
      expect(
        await db
          .select({ status: invitation.status })
          .from(invitation)
          .where(eq(invitation.inviterId, f.ownerId))
      ).toEqual([{ status: 'cancelled' }])
    }
  )

  check('refuses deleting a Project people keep being invited to', async () => {
    const f = await fixture(false, 1)
    let sending = holdSend(f, f.ids[0])
    await sending.pid
    const deletion = removeProject(f).catch((error: unknown) => error)
    try {
      /** Each send queues behind the attempt the one before it spoils, so every attempt meets one. */
      for (let attempt = 1; attempt <= 5; attempt++) {
        const deletionPid = await waitUntilBlockedBy(
          await sending.pid,
          "lock='invitation_mutation'"
        )
        const next = holdSend(f, f.ids[0])
        await waitUntilBlockedBy(deletionPid)
        await sending.commit()
        sending = next
      }
      expect(await deletion).toMatchObject({
        code: 'conflict',
        message: 'Someone was invited to this project while it was being deleted. Try again.',
      })
    } finally {
      await sending.commit()
    }
    const [record] = await db.select().from(project).where(eq(project.id, f.projectId))
    expect(record.archivedAt).toBeNull()
  })

  check(
    'refuses a caller who may not delete the Project without waiting for its invitations',
    async () => {
      const f = await fixture()
      const invitations = holdInvitationKeys(f.ids)
      await invitations.pid
      try {
        await expect(
          removeProject(f, createSessionPrincipal({ userId: f.outsiderId }))
        ).rejects.toMatchObject({ code: 'not_found' })
        await expect(removeProject(f, f.teammate)).rejects.toMatchObject({ code: 'forbidden' })
        /** Now an admin of every environment, which is not enough for one the organization made. */
        await db.insert(permissions).values({
          id: generateId(),
          entityType: 'workspace',
          entityId: f.ids[1],
          userId: f.teammateId,
          permissionType: 'admin',
        })
        await db
          .update(workspace)
          .set({ managedByOrganization: true })
          .where(eq(workspace.id, f.ids[0]))
        await expect(removeProject(f, f.teammate)).rejects.toMatchObject({
          code: 'forbidden',
          message: MANAGED_WORKSPACE_DELETION_REFUSED,
        })
      } finally {
        await invitations.commit()
      }
    }
  )
})
