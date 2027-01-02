import { db } from '@sim/db'
import {
  account,
  apiKey,
  chat,
  copilotChats,
  credential,
  document,
  environment,
  folder,
  knowledgeBase,
  member,
  organization,
  permissionGroup,
  permissions,
  project,
  simLink,
  ssoProvider,
  user,
  userStats,
  userTableDefinitions,
  userTableRows,
  workflow,
  workflowMcpServer,
  workspace,
  workspaceEnvironment,
  workspaceFile,
  workspaceFiles,
  workspaceFileVersion,
} from '@sim/db/schema'
import { readTestDatabaseUrl } from '@sim/db/testing/test-infrastructure'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { createDeferred } from '@sim/testing/helpers/deferred'
import { generateId } from '@sim/utils/id'
import { and, eq, inArray, sql } from 'drizzle-orm'
import { afterAll, describe, expect, it } from 'vitest'
import { removeUserFromOrganization } from '@/lib/billing/organizations/membership'
import {
  listSharedResourceProjectIdsForUser,
  lockProjectsForResourceDepartureTx,
} from '@/lib/projects/resource-handoff'
import { deleteUserAccount, getAccountDeletionPlan } from '@/lib/users/account-deletion'
import { buildNewWorkflowRow } from '@/lib/workflows/persistence/new-workflow-row'
import { revokeWorkspaceAccessTx } from '@/lib/workspaces/access/workspace-access'
import { detachOrganizationWorkspacesTx } from '@/lib/workspaces/organization-workspaces'
import { listSharedResourceWorkspaceIdsForUser } from '@/lib/workspaces/resource-handoff'

readTestDatabaseUrl()

const userIds: string[] = []
const workspaceIds: string[] = []
const organizationIds: string[] = []
const projectFileIds: string[] = []
const projectFolderIds: string[] = []

async function seedResources(archived: boolean, joined = true) {
  const ownerId = generateId()
  const departingId = generateId()
  const workspaceId = generateId()
  userIds.push(ownerId, departingId)
  workspaceIds.push(workspaceId)
  await db.insert(user).values(
    [ownerId, departingId].map((id) => ({
      id,
      name: 'Lifecycle fixture',
      email: `${id}@example.test`,
      emailVerified: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    }))
  )
  const [fixtureWorkspace] = await insertWorkspaceFixture(db, {
    id: workspaceId,
    name: 'Lifecycle fixture',
    ownerId,
    billedAccountUserId: ownerId,
    archivedAt: archived ? new Date() : null,
  })
  await db.insert(permissions).values(
    (joined ? [ownerId, departingId] : [ownerId]).map((userId) => ({
      id: generateId(),
      userId,
      entityType: 'workspace',
      entityId: workspaceId,
      permissionType: 'admin' as const,
    }))
  )
  const workflowId = generateId()
  const chatId = generateId()
  const folderId = generateId()
  const tableId = generateId()
  const rowId = generateId()
  const kbId = generateId()
  const documentId = generateId()
  const fileId = generateId()
  const legacyFileId = generateId()
  const versionId = generateId()
  const archivedAt = archived ? new Date() : null
  await db.insert(workflow).values({
    id: workflowId,
    userId: departingId,
    workspaceId,
    name: 'Retained workflow',
    lastSynced: new Date(),
    createdAt: new Date(),
    updatedAt: new Date(),
    archivedAt,
  })
  await db.insert(chat).values({
    id: chatId,
    workflowId,
    userId: departingId,
    identifier: chatId,
    title: 'Retained deployment',
    archivedAt,
  })
  await db.insert(folder).values({
    id: folderId,
    resourceType: 'file',
    name: 'Retained folder',
    userId: departingId,
    workspaceId,
    deletedAt: archivedAt,
  })
  await db.insert(userTableDefinitions).values({
    id: tableId,
    workspaceId,
    name: 'Retained table',
    schema: { columns: [] },
    createdBy: departingId,
    archivedAt,
  })
  await db.insert(userTableRows).values({
    id: rowId,
    tableId,
    workspaceId,
    data: { retained: true },
    createdBy: departingId,
  })
  await db.insert(knowledgeBase).values({
    id: kbId,
    workspaceId,
    name: 'Retained knowledge',
    userId: departingId,
    deletedAt: archivedAt,
  })
  await db.insert(document).values({
    id: documentId,
    knowledgeBaseId: kbId,
    filename: 'retained.txt',
    fileUrl: 'data:text/plain,retained',
    fileSize: 8,
    mimeType: 'text/plain',
    uploadedBy: departingId,
  })
  await db.insert(workspaceFiles).values({
    id: fileId,
    key: `workspace/${workspaceId}/${fileId}.txt`,
    workspaceId,
    folderId,
    userId: departingId,
    context: 'workspace',
    originalName: 'retained.txt',
    contentType: 'text/plain',
    sizeBytes: 8,
    deletedAt: archivedAt,
  })
  await db.insert(workspaceFileVersion).values({
    id: versionId,
    fileId,
    workspaceId,
    version: 1,
    key: `workspace/${workspaceId}/${versionId}.txt`,
    sizeBytes: 8,
    contentType: 'text/plain',
    source: 'upload',
    authorUserIds: [departingId],
  })
  await db.insert(workspaceFile).values({
    id: legacyFileId,
    workspaceId,
    uploadedBy: departingId,
    name: 'legacy.txt',
    key: `workspace/${workspaceId}/${legacyFileId}.txt`,
    size: 8,
    type: 'text/plain',
    deletedAt: archivedAt,
  })
  return {
    projectId: fixtureWorkspace.projectId,
    ownerId,
    departingId,
    workspaceId,
    workflowId,
    chatId,
    folderId,
    tableId,
    rowId,
    kbId,
    documentId,
    fileId,
    legacyFileId,
    versionId,
    archivedAt,
  }
}

async function assertTransferred(fixture: Awaited<ReturnType<typeof seedResources>>) {
  const { ownerId } = fixture
  expect
    .soft(await db.select().from(workflow).where(eq(workflow.id, fixture.workflowId)))
    .toMatchObject([{ userId: ownerId, archivedAt: fixture.archivedAt }])
  expect
    .soft(await db.select().from(chat).where(eq(chat.id, fixture.chatId)))
    .toMatchObject([{ userId: ownerId, archivedAt: fixture.archivedAt }])
  expect
    .soft(await db.select().from(folder).where(eq(folder.id, fixture.folderId)))
    .toMatchObject([{ userId: ownerId, deletedAt: fixture.archivedAt }])
  expect
    .soft(
      await db
        .select()
        .from(userTableDefinitions)
        .where(eq(userTableDefinitions.id, fixture.tableId))
    )
    .toMatchObject([{ createdBy: ownerId, archivedAt: fixture.archivedAt }])
  expect
    .soft(await db.select().from(knowledgeBase).where(eq(knowledgeBase.id, fixture.kbId)))
    .toMatchObject([{ userId: ownerId, deletedAt: fixture.archivedAt }])
  expect
    .soft(await db.select().from(workspaceFiles).where(eq(workspaceFiles.id, fixture.fileId)))
    .toMatchObject([
      { userId: ownerId, folderId: fixture.folderId, sizeBytes: 8, deletedAt: fixture.archivedAt },
    ])
  expect
    .soft(await db.select().from(workspaceFile).where(eq(workspaceFile.id, fixture.legacyFileId)))
    .toMatchObject([{ uploadedBy: ownerId, deletedAt: fixture.archivedAt }])
}

async function assertRetained(fixture: Awaited<ReturnType<typeof seedResources>>) {
  const { departingId, workspaceId } = fixture
  await assertTransferred(fixture)
  expect.soft(await db.select().from(user).where(eq(user.id, departingId))).toHaveLength(0)
  expect
    .soft(await db.select().from(workspace).where(eq(workspace.id, workspaceId)))
    .toHaveLength(1)
  expect
    .soft(await db.select().from(userTableRows).where(eq(userTableRows.id, fixture.rowId)))
    .toMatchObject([{ data: { retained: true }, createdBy: null }])
  expect
    .soft(await db.select().from(document).where(eq(document.id, fixture.documentId)))
    .toMatchObject([{ uploadedBy: null, fileSize: 8 }])
  expect
    .soft(
      await db
        .select()
        .from(workspaceFileVersion)
        .where(eq(workspaceFileVersion.id, fixture.versionId))
    )
    .toMatchObject([{ authorUserIds: [departingId], version: 1 }])
  expect
    .soft(
      await db
        .select()
        .from(permissions)
        .where(and(eq(permissions.entityId, workspaceId), eq(permissions.userId, departingId)))
    )
    .toHaveLength(0)
}

afterAll(async () => {
  if (projectFileIds.length)
    await db.delete(workspaceFiles).where(inArray(workspaceFiles.id, projectFileIds))
  if (projectFolderIds.length) await db.delete(folder).where(inArray(folder.id, projectFolderIds))
  if (workspaceIds.length) await deleteWorkspaceFixture(db, inArray(workspace.id, workspaceIds))
  if (organizationIds.length)
    await db.delete(organization).where(inArray(organization.id, organizationIds))
  if (userIds.length) await db.delete(user).where(inArray(user.id, userIds))
})

describe('shared resource retention across workspace departure and account erasure', () => {
  it.each([false, true])(
    'retains shared roots and their children after removal (archived=%s)',
    async (archived) => {
      const fixture = await seedResources(archived)
      const result = await db.transaction((tx) =>
        revokeWorkspaceAccessTx(tx, {
          workspaceId: fixture.workspaceId,
          userId: fixture.departingId,
        })
      )
      expect(result.revoked).toBe(true)
      await assertTransferred(fixture)
      await deleteUserAccount(fixture.departingId, { recordIdentity: false })
      await assertRetained(fixture)
    }
  )

  it('refuses a departing owner handoff to a billed account without existing access', async () => {
    const fixture = await seedResources(false)
    await db
      .update(workspace)
      .set({ ownerId: fixture.departingId })
      .where(eq(workspace.id, fixture.workspaceId))
    await db
      .delete(permissions)
      .where(
        and(eq(permissions.entityId, fixture.workspaceId), eq(permissions.userId, fixture.ownerId))
      )
    const result = await db.transaction((tx) =>
      revokeWorkspaceAccessTx(tx, {
        workspaceId: fixture.workspaceId,
        userId: fixture.departingId,
      })
    )
    expect(result).toEqual({
      revoked: false,
      reason: 'unresolved-workflows',
      unresolvedWorkspaceIds: [fixture.workspaceId],
    })
    expect(
      await db
        .select({ ownerId: workspace.ownerId })
        .from(workspace)
        .where(eq(workspace.id, fixture.workspaceId))
    ).toEqual([{ ownerId: fixture.departingId }])
    expect(
      await db
        .select({ userId: workspaceFiles.userId })
        .from(workspaceFiles)
        .where(eq(workspaceFiles.id, fixture.fileId))
    ).toEqual([{ userId: fixture.departingId }])
    expect(
      await db
        .select()
        .from(permissions)
        .where(
          and(
            eq(permissions.entityId, fixture.workspaceId),
            eq(permissions.userId, fixture.ownerId)
          )
        )
    ).toHaveLength(0)
    expect(
      await db
        .select()
        .from(permissions)
        .where(
          and(
            eq(permissions.entityId, fixture.workspaceId),
            eq(permissions.userId, fixture.departingId)
          )
        )
    ).toHaveLength(1)
  })

  it('previews a missing creator-only Project successor grant before deleting an account', async () => {
    const fixture = await seedResources(false)
    const [binding] = await db.select().from(workspace).where(eq(workspace.id, fixture.workspaceId))
    const fileId = generateId()
    projectFileIds.push(fileId)
    await db.insert(workspaceFiles).values({
      id: fileId,
      userId: fixture.departingId,
      projectId: binding.projectId,
      context: 'project',
      key: `project/${binding.projectId}/${fileId}`,
      originalName: 'retained',
      contentType: 'text/plain',
      sizeBytes: 1,
    })
    await db
      .update(permissions)
      .set({ permissionType: 'read' })
      .where(
        and(eq(permissions.entityId, fixture.workspaceId), eq(permissions.userId, fixture.ownerId))
      )
    const plan = await getAccountDeletionPlan(fixture.departingId)
    expect(plan.blockers).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          message: 'Project successor must administer every surviving environment',
        }),
      ])
    )
  })

  it('allows Project creator departure with a valid successor in an organization without an owner', async () => {
    const fixture = await seedResources(false, false)
    const organizationId = generateId()
    organizationIds.push(organizationId)
    await db
      .insert(organization)
      .values({ id: organizationId, name: 'Project succession', slug: organizationId })
    await db.insert(member).values([
      {
        id: generateId(),
        organizationId,
        userId: fixture.ownerId,
        role: 'admin',
        createdAt: new Date(),
      },
    ])
    await db.transaction(async (tx) => {
      await tx.update(project).set({ organizationId }).where(eq(project.id, fixture.projectId))
      await tx
        .update(workspace)
        .set({ organizationId, workspaceMode: 'organization' })
        .where(eq(workspace.id, fixture.workspaceId))
    })
    const fileId = generateId()
    const folderId = generateId()
    projectFileIds.push(fileId)
    projectFolderIds.push(folderId)
    await db.insert(folder).values({
      id: folderId,
      resourceType: 'file',
      name: 'Project files',
      projectId: fixture.projectId,
      userId: fixture.departingId,
    })
    await db.insert(workspaceFiles).values({
      id: fileId,
      userId: fixture.departingId,
      projectId: fixture.projectId,
      folderId,
      context: 'project',
      key: `project/${fixture.projectId}/${fileId}`,
      originalName: 'retained.txt',
      contentType: 'text/plain',
      sizeBytes: 1,
    })
    expect((await getAccountDeletionPlan(fixture.departingId)).blockers).toEqual([])
    await deleteUserAccount(fixture.departingId, { recordIdentity: false })
    expect(
      await db
        .select({ userId: workspaceFiles.userId })
        .from(workspaceFiles)
        .where(eq(workspaceFiles.id, fileId))
    ).toEqual([{ userId: fixture.ownerId }])
    expect(
      await db.select({ userId: folder.userId }).from(folder).where(eq(folder.id, folderId))
    ).toEqual([{ userId: fixture.ownerId }])
    await db.delete(workspaceFiles).where(eq(workspaceFiles.id, fileId))
    await db.delete(folder).where(eq(folder.id, folderId))
  })

  it('retains workspace-logo bindings after uploader departure and deletion', async () => {
    const fixture = await seedResources(false)
    const logoId = generateId()
    await db.insert(workspaceFiles).values({
      id: logoId,
      userId: fixture.departingId,
      workspaceId: fixture.workspaceId,
      key: `workspace-logos/${fixture.workspaceId}/${logoId}.png`,
      context: 'workspace-logos',
      originalName: 'logo.png',
      contentType: 'image/png',
      sizeBytes: 8,
    })
    await db.transaction((tx) =>
      revokeWorkspaceAccessTx(tx, {
        workspaceId: fixture.workspaceId,
        userId: fixture.departingId,
      })
    )
    await deleteUserAccount(fixture.departingId, { recordIdentity: false })
    expect(
      await db.select().from(workspaceFiles).where(eq(workspaceFiles.id, logoId))
    ).toMatchObject([
      { userId: fixture.ownerId, workspaceId: fixture.workspaceId, context: 'workspace-logos' },
    ])
  })

  it('preserves an implicit original upload when its creator leaves', async () => {
    const fixture = await seedResources(false)
    await db.delete(workspaceFileVersion).where(eq(workspaceFileVersion.fileId, fixture.fileId))
    await db.transaction((tx) =>
      revokeWorkspaceAccessTx(tx, {
        workspaceId: fixture.workspaceId,
        userId: fixture.departingId,
      })
    )
    expect(
      await db
        .select()
        .from(workspaceFileVersion)
        .where(eq(workspaceFileVersion.fileId, fixture.fileId))
    ).toMatchObject([
      { version: 1, source: 'upload', authorUserIds: [fixture.departingId], supersededAt: null },
    ])
    await deleteUserAccount(fixture.departingId, { recordIdentity: false })
    expect(
      await db
        .select()
        .from(workspaceFileVersion)
        .where(eq(workspaceFileVersion.fileId, fixture.fileId))
    ).toMatchObject([{ version: 1, authorUserIds: [fixture.departingId] }])
  })

  it('hands off more files than Postgres accepts bind parameters', async () => {
    const fixture = await seedResources(false)
    /** More ids than Postgres's 65,535 bind parameters per statement. */
    const bulkFileCount = 66_000
    await db.execute(sql`
      INSERT INTO ${workspaceFiles} (id, key, user_id, workspace_id, context, original_name, content_type)
      SELECT ${fixture.workspaceId} || '-kb-' || n, ${fixture.workspaceId} || '/kb/' || n,
        ${fixture.departingId}, ${fixture.workspaceId}, 'knowledge-base', 'bulk.txt', 'text/plain'
      FROM generate_series(1, ${bulkFileCount}) AS n
    `)
    const result = await db.transaction((tx) =>
      revokeWorkspaceAccessTx(tx, {
        workspaceId: fixture.workspaceId,
        userId: fixture.departingId,
      })
    )
    expect(result.revoked).toBe(true)
    expect(
      await db
        .select({ userId: workspaceFiles.userId, files: sql<number>`count(*)::int` })
        .from(workspaceFiles)
        .where(eq(workspaceFiles.workspaceId, fixture.workspaceId))
        .groupBy(workspaceFiles.userId)
    ).toEqual([{ userId: fixture.ownerId, files: bulkFileCount + 1 }])
    await assertTransferred(fixture)
  })

  it('scopes a departure’s ownership scan to the workspaces and Projects it leaves', async () => {
    const fixture = await seedResources(false)
    const elsewhereId = generateId()
    workspaceIds.push(elsewhereId)
    const [elsewhere] = await insertWorkspaceFixture(db, {
      id: elsewhereId,
      name: 'Elsewhere fixture',
      ownerId: fixture.ownerId,
      billedAccountUserId: fixture.ownerId,
    })
    const elsewhereFolderId = generateId()
    const projectFolders = [fixture.projectId, elsewhere.projectId].map((projectId) => ({
      id: generateId(),
      resourceType: 'file' as const,
      name: 'Project folder',
      userId: fixture.departingId,
      projectId,
    }))
    projectFolderIds.push(...projectFolders.map((row) => row.id))
    await db.insert(folder).values([
      {
        id: elsewhereFolderId,
        resourceType: 'workflow',
        name: 'Elsewhere folder',
        userId: fixture.departingId,
        workspaceId: elsewhereId,
      },
      ...projectFolders,
    ])

    expect(await listSharedResourceWorkspaceIdsForUser(db, fixture.departingId)).toEqual(
      [fixture.workspaceId, elsewhereId].sort()
    )
    expect(
      await listSharedResourceWorkspaceIdsForUser(db, fixture.departingId, [fixture.workspaceId])
    ).toEqual([fixture.workspaceId])
    expect(await listSharedResourceWorkspaceIdsForUser(db, fixture.departingId, [])).toEqual([])
    expect(
      await listSharedResourceProjectIdsForUser(db, fixture.departingId, [fixture.projectId])
    ).toEqual([fixture.projectId])

    const result = await db.transaction((tx) =>
      revokeWorkspaceAccessTx(tx, { workspaceId: fixture.workspaceId, userId: fixture.departingId })
    )
    expect(result.revoked).toBe(true)
    await assertTransferred(fixture)
    const [left] = await db
      .select({ userId: folder.userId })
      .from(folder)
      .where(eq(folder.id, elsewhereFolderId))
    expect(left.userId).toBe(fixture.departingId)
  })

  it('repairs references left by departures before the handoff fix', async () => {
    const fixture = await seedResources(true, false)
    await deleteUserAccount(fixture.departingId, { recordIdentity: false })
    await assertRetained(fixture)
  })

  it('retains a shared root committed while account deletion waits for its creator', async () => {
    const fixture = await seedResources(false, false)
    const tableId = generateId()
    const ready = createDeferred<number>()
    const release = createDeferred<void>()
    const writer = db.transaction(async (tx) => {
      await tx.insert(userTableDefinitions).values({
        id: tableId,
        workspaceId: fixture.workspaceId,
        name: 'Concurrent table',
        schema: { columns: [] },
        createdBy: fixture.departingId,
      })
      const [connection] = await tx.execute<{ pid: number }>(sql`SELECT pg_backend_pid() AS pid`)
      ready.resolve(connection.pid)
      await release.promise
    })
    const writerPid = await ready.promise
    const deletion = deleteUserAccount(fixture.departingId, { recordIdentity: false })
    try {
      await expect
        .poll(
          async () => {
            const rows = await db.execute(
              sql`SELECT 1 FROM pg_stat_activity WHERE ${writerPid} = ANY(pg_blocking_pids(pid))`
            )
            return rows.length
          },
          { timeout: 5000 }
        )
        .toBeGreaterThan(0)
    } finally {
      release.resolve()
      await writer
      await deletion
    }
    expect(
      await db.select().from(userTableDefinitions).where(eq(userTableDefinitions.id, tableId))
    ).toMatchObject([{ createdBy: fixture.ownerId }])
    await assertRetained(fixture)
  })

  it.each(['deletion', 'detachment'] as const)(
    'serializes account deletion with organization detachment (%s first)',
    async (first) => {
      const fixture = await seedResources(false, false)
      const organizationId = generateId()
      const groupId = generateId()
      await db.insert(userStats).values({ id: generateId(), userId: fixture.ownerId })
      organizationIds.push(organizationId)
      await db
        .insert(organization)
        .values({ id: organizationId, name: 'Concurrent organization', slug: organizationId })
      await db.insert(member).values({
        id: generateId(),
        organizationId,
        userId: fixture.ownerId,
        role: 'owner',
        createdAt: new Date(),
      })
      await db.transaction(async (tx) => {
        await tx.update(project).set({ organizationId }).where(eq(project.id, fixture.projectId))
        await tx
          .update(workspace)
          .set({
            organizationId,
            workspaceMode: 'organization',
            billedAccountUserId: fixture.departingId,
          })
          .where(eq(workspace.id, fixture.workspaceId))
      })
      await db.insert(permissionGroup).values({
        id: groupId,
        organizationId,
        name: 'Retained policy',
        createdBy: fixture.departingId,
        config: {},
      })
      const ready = createDeferred<number>()
      const release = createDeferred<void>()
      const blocker = db.transaction(async (tx) => {
        await tx
          .select({ id: workspace.id })
          .from(workspace)
          .where(eq(workspace.id, fixture.workspaceId))
          .for('no key update')
        const [connection] = await tx.execute<{ pid: number }>(sql`SELECT pg_backend_pid() AS pid`)
        ready.resolve(connection.pid)
        await release.promise
      })
      const blockerPid = await ready.promise
      const operations = {
        deletion: () => deleteUserAccount(fixture.departingId, { recordIdentity: false }),
        detachment: () =>
          db.transaction((tx) => detachOrganizationWorkspacesTx(tx, organizationId)),
      }
      const pending: Promise<PromiseSettledResult<unknown>[]>[] = []
      try {
        for (const operation of [
          first,
          first === 'deletion' ? 'detachment' : 'deletion',
        ] as const) {
          pending.push(Promise.allSettled([operations[operation]()]))
          await expect
            .poll(
              async () =>
                (
                  await db.execute(sql`
                    WITH RECURSIVE blocked(pid) AS (
                      SELECT pid FROM pg_stat_activity WHERE ${blockerPid} = ANY(pg_blocking_pids(pid))
                      UNION
                      SELECT activity.pid FROM pg_stat_activity activity
                      JOIN blocked ON blocked.pid = ANY(pg_blocking_pids(activity.pid))
                    ) SELECT pid FROM blocked
                  `)
                ).length,
              { timeout: 5000 }
            )
            .toBe(pending.length)
        }
      } finally {
        release.resolve()
        await blocker
        expect(
          (await Promise.all(pending)).flat().filter((result) => result.status === 'rejected')
        ).toEqual([])
      }
      await assertRetained(fixture)
      expect(
        await db
          .select({
            organizationId: workspace.organizationId,
            ownerId: workspace.ownerId,
            billedAccountUserId: workspace.billedAccountUserId,
          })
          .from(workspace)
          .where(eq(workspace.id, fixture.workspaceId))
      ).toEqual([
        { organizationId: null, ownerId: fixture.ownerId, billedAccountUserId: fixture.ownerId },
      ])
      expect(
        await db
          .select({ createdBy: permissionGroup.createdBy })
          .from(permissionGroup)
          .where(eq(permissionGroup.id, groupId))
      ).toEqual([{ createdBy: fixture.ownerId }])
    }
  )

  it.each(['removal', 'deletion'] as const)(
    'serializes Project successor removal when %s acquires its lifecycle locks first',
    async (first) => {
      const fixture = await seedResources(false, false)
      const successorId = generateId()
      const grantId = generateId()
      userIds.push(successorId)
      await db.insert(user).values({
        id: successorId,
        name: 'Project successor',
        email: `${successorId}@example.test`,
        emailVerified: true,
        createdAt: new Date(),
        updatedAt: new Date(),
      })
      await db.insert(userStats).values({ id: generateId(), userId: successorId })
      await db
        .update(project)
        .set({ ownerId: fixture.departingId })
        .where(eq(project.id, fixture.projectId))
      await db
        .update(permissions)
        .set({ permissionType: 'write' })
        .where(eq(permissions.entityId, fixture.workspaceId))
      await db.insert(permissions).values({
        id: grantId,
        userId: successorId,
        entityId: fixture.workspaceId,
        entityType: 'workspace',
        permissionType: 'admin',
      })
      expect((await getAccountDeletionPlan(fixture.departingId)).blockers).toEqual([])
      const ready = createDeferred<number>()
      const release = createDeferred<void>()
      const holding = db.transaction(async (tx) => {
        if (first === 'removal') {
          await lockProjectsForResourceDepartureTx(tx, [fixture.workspaceId])
          await tx
            .select()
            .from(workspace)
            .where(eq(workspace.id, fixture.workspaceId))
            .for('no key update')
        } else {
          await tx
            .select()
            .from(knowledgeBase)
            .where(eq(knowledgeBase.id, fixture.kbId))
            .for('update')
        }
        const [connection] = await tx.execute<{ pid: number }>(sql`SELECT pg_backend_pid() AS pid`)
        ready.resolve(connection.pid)
        await release.promise
        if (first === 'removal') {
          return revokeWorkspaceAccessTx(tx, {
            workspaceId: fixture.workspaceId,
            userId: successorId,
            expectedPermissionId: grantId,
          })
        }
      })
      const holderPid = await ready.promise
      const holderOutcome = Promise.allSettled([holding])
      const deleting = Promise.allSettled([
        deleteUserAccount(fixture.departingId, { recordIdentity: false }),
      ])
      let removal: Promise<PromiseSettledResult<unknown>[]> | undefined
      try {
        await expect
          .poll(
            async () =>
              (
                await db.execute(
                  sql`SELECT pid FROM pg_stat_activity WHERE ${holderPid} = ANY(pg_blocking_pids(pid))`
                )
              ).length,
            { timeout: 5000 }
          )
          .toBeGreaterThan(0)
        if (first === 'deletion') {
          removal = Promise.allSettled([
            db.transaction((tx) =>
              revokeWorkspaceAccessTx(tx, {
                workspaceId: fixture.workspaceId,
                userId: successorId,
                expectedPermissionId: grantId,
              })
            ),
          ])
          await expect
            .poll(
              async () =>
                (
                  await db.execute(
                    sql`SELECT waiter.pid FROM pg_stat_activity waiter WHERE EXISTS (SELECT 1 FROM pg_stat_activity deleter WHERE ${holderPid} = ANY(pg_blocking_pids(deleter.pid)) AND deleter.pid = ANY(pg_blocking_pids(waiter.pid)))`
                  )
                ).length,
              { timeout: 5000 }
            )
            .toBeGreaterThan(0)
        }
      } finally {
        release.resolve()
      }
      expect((await holderOutcome).filter((result) => result.status === 'rejected')).toEqual([])
      const deleted = await deleting
      if (first === 'removal') {
        expect(deleted).toMatchObject([
          {
            status: 'rejected',
            reason: {
              name: 'ProjectConflictError',
              message: expect.stringContaining('Give a teammate admin access'),
            },
          },
        ])
        expect(
          await db
            .select({ ownerId: project.ownerId })
            .from(project)
            .where(eq(project.id, fixture.projectId))
        ).toEqual([{ ownerId: fixture.departingId }])
        expect(
          await db
            .select({ userId: knowledgeBase.userId })
            .from(knowledgeBase)
            .where(eq(knowledgeBase.id, fixture.kbId))
        ).toEqual([{ userId: fixture.departingId }])
        await db.insert(permissions).values({
          id: generateId(),
          userId: successorId,
          entityId: fixture.workspaceId,
          entityType: 'workspace',
          permissionType: 'admin',
        })
        await deleteUserAccount(fixture.departingId, { recordIdentity: false })
      } else {
        expect(deleted.filter((result) => result.status === 'rejected')).toEqual([])
        expect((await removal)?.filter((result) => result.status === 'rejected')).toEqual([])
      }
      expect(
        await db
          .select({ ownerId: project.ownerId })
          .from(project)
          .where(eq(project.id, fixture.projectId))
      ).toEqual([{ ownerId: successorId }])
      await assertRetained(fixture)
    }
  )

  it.each([
    ['shared', 'user'],
    ['shared', 'workspace'],
    ['private', 'user'],
    ['private', 'workspace'],
  ] as const)(
    'handles an admitted create in a %s workspace with its %s FK lock acquired first',
    async (scope, first) => {
      const fixture = await seedResources(false, false)
      if (scope === 'private') {
        await db
          .update(project)
          .set({ ownerId: fixture.departingId })
          .where(eq(project.id, fixture.projectId))
        await db.delete(permissions).where(eq(permissions.entityId, fixture.workspaceId))
        await db
          .update(workspace)
          .set({ ownerId: fixture.departingId, billedAccountUserId: fixture.departingId })
          .where(eq(workspace.id, fixture.workspaceId))
      }
      const kbId = generateId()
      const ready = createDeferred<number>()
      const release = createDeferred<void>()
      const creating = db.transaction(async (tx) => {
        /** Pause between FK checks to exercise both orders independently of constraint trigger names. */
        if (first === 'user') {
          await tx
            .select({ id: user.id })
            .from(user)
            .where(eq(user.id, fixture.departingId))
            .for('key share')
        } else {
          await tx
            .select({ id: workspace.id })
            .from(workspace)
            .where(eq(workspace.id, fixture.workspaceId))
            .for('key share')
        }
        const [connection] = await tx.execute<{ pid: number }>(sql`SELECT pg_backend_pid() AS pid`)
        ready.resolve(connection.pid)
        await release.promise
        await tx.insert(knowledgeBase).values({
          id: kbId,
          name: 'Admitted knowledge base',
          userId: fixture.departingId,
          workspaceId: fixture.workspaceId,
        })
      })
      const creatorPid = await ready.promise
      let settled = false
      const deleting = Promise.allSettled([
        deleteUserAccount(fixture.departingId, { recordIdentity: false }),
      ]).then((results) => {
        settled = true
        return results
      })
      const created = Promise.allSettled([creating])
      try {
        await expect
          .poll(
            async () =>
              settled ||
              (
                await db.execute(
                  sql`SELECT pid FROM pg_stat_activity WHERE ${creatorPid} = ANY(pg_blocking_pids(pid))`
                )
              ).length > 0,
            { timeout: 5000 }
          )
          .toBe(true)
      } finally {
        release.resolve()
      }
      expect((await created).filter((result) => result.status === 'rejected')).toEqual([])
      const result = await deleting
      if (first === 'user') {
        expect(result).toMatchObject([
          {
            status: 'rejected',
            reason: {
              name: 'AccountDeletionBlockedError',
              message: expect.stringContaining('in use'),
            },
          },
        ])
        expect(
          await db.select({ id: user.id }).from(user).where(eq(user.id, fixture.departingId))
        ).toEqual([{ id: fixture.departingId }])
        expect(
          await db
            .select({ id: workspace.id })
            .from(workspace)
            .where(eq(workspace.id, fixture.workspaceId))
        ).toEqual([{ id: fixture.workspaceId }])
        expect(
          await db
            .select({ userId: knowledgeBase.userId })
            .from(knowledgeBase)
            .where(eq(knowledgeBase.id, kbId))
        ).toEqual([{ userId: fixture.departingId }])
        await deleteUserAccount(fixture.departingId, { recordIdentity: false })
      } else {
        expect(result.filter((entry) => entry.status === 'rejected')).toEqual([])
      }
      if (scope === 'shared') {
        await assertRetained(fixture)
        expect(
          await db
            .select({ userId: knowledgeBase.userId })
            .from(knowledgeBase)
            .where(eq(knowledgeBase.id, kbId))
        ).toEqual([{ userId: fixture.ownerId }])
      } else {
        expect(
          await db
            .select({ id: workspace.id })
            .from(workspace)
            .where(eq(workspace.id, fixture.workspaceId))
        ).toEqual([])
        expect(
          await db
            .select({ id: knowledgeBase.id })
            .from(knowledgeBase)
            .where(eq(knowledgeBase.id, kbId))
        ).toEqual([])
        expect(
          await db.select({ id: user.id }).from(user).where(eq(user.id, fixture.departingId))
        ).toEqual([])
      }
    }
  )

  it('retains a workflow created while account deletion waits for its workspace', async () => {
    const fixture = await seedResources(false, false)
    const workflowId = generateId()
    const ready = createDeferred<number>()
    const release = createDeferred<void>()
    const creating = db.transaction(async (tx) => {
      const row = await buildNewWorkflowRow(tx, {
        id: workflowId,
        userId: fixture.departingId,
        ownerIsStandIn: false,
        workspaceId: fixture.workspaceId,
        folderId: null,
        name: 'Concurrent workflow',
        description: null,
      })
      const [connection] = await tx.execute<{ pid: number }>(sql`SELECT pg_backend_pid() AS pid`)
      ready.resolve(connection.pid)
      await release.promise
      await tx.insert(workflow).values(row)
    })
    const creatorPid = await ready.promise
    const outcomes = Promise.allSettled([
      creating,
      deleteUserAccount(fixture.departingId, { recordIdentity: false }),
    ])
    try {
      await expect
        .poll(
          async () =>
            (
              await db.execute(
                sql`SELECT pid FROM pg_stat_activity WHERE ${creatorPid} = ANY(pg_blocking_pids(pid))`
              )
            ).length,
          { timeout: 5000 }
        )
        .toBeGreaterThan(0)
    } finally {
      release.resolve()
    }
    expect((await outcomes).filter((result) => result.status === 'rejected')).toEqual([])
    await assertRetained(fixture)
    expect(
      await db.select({ userId: workflow.userId }).from(workflow).where(eq(workflow.id, workflowId))
    ).toEqual([{ userId: fixture.ownerId }])
  })

  it.each(['workspace', 'organization'] as const)(
    'refuses a new resource scope discovered while waiting for workspace locks (%s)',
    async (scope) => {
      const fixture = await seedResources(false, false)
      const scopeId = generateId()
      const resourceId = generateId()
      if (scope === 'workspace') {
        workspaceIds.push(scopeId)
        await insertWorkspaceFixture(db, {
          id: scopeId,
          name: 'New scope',
          ownerId: fixture.ownerId,
          billedAccountUserId: fixture.ownerId,
        })
      } else {
        organizationIds.push(scopeId)
        await db.insert(organization).values({ id: scopeId, name: 'New scope', slug: scopeId })
      }
      const ready = createDeferred<number>()
      const release = createDeferred<void>()
      const blocker = db.transaction(async (tx) => {
        await tx
          .select({ id: workspace.id })
          .from(workspace)
          .where(eq(workspace.id, fixture.workspaceId))
          .for('share')
        const [connection] = await tx.execute<{ pid: number }>(sql`SELECT pg_backend_pid() AS pid`)
        ready.resolve(connection.pid)
        await release.promise
      })
      const blockerPid = await ready.promise
      const outcome = Promise.allSettled([
        deleteUserAccount(fixture.departingId, { recordIdentity: false }),
      ])
      try {
        await expect
          .poll(
            async () =>
              (
                await db.execute(
                  sql`SELECT pid FROM pg_stat_activity WHERE ${blockerPid} = ANY(pg_blocking_pids(pid))`
                )
              ).length,
            { timeout: 5000 }
          )
          .toBeGreaterThan(0)
        if (scope === 'workspace') {
          await db.insert(userTableDefinitions).values({
            id: resourceId,
            workspaceId: scopeId,
            name: 'Concurrent table',
            schema: { columns: [] },
            createdBy: fixture.departingId,
          })
        } else {
          await db.insert(permissionGroup).values({
            id: resourceId,
            organizationId: scopeId,
            name: 'Concurrent policy',
            config: {},
            createdBy: fixture.departingId,
          })
        }
      } finally {
        release.resolve()
        await blocker
      }
      expect(await outcome).toMatchObject([
        {
          status: 'rejected',
          reason: {
            name: 'AccountDeletionBlockedError',
            message: expect.stringContaining('Shared resources changed'),
          },
        },
      ])
      expect(
        await db.select({ id: user.id }).from(user).where(eq(user.id, fixture.departingId))
      ).toEqual([{ id: fixture.departingId }])
      const resource = scope === 'workspace' ? userTableDefinitions : permissionGroup
      expect(
        await db
          .select({ createdBy: resource.createdBy })
          .from(resource)
          .where(eq(resource.id, resourceId))
      ).toEqual([{ createdBy: fixture.departingId }])
    }
  )

  it('rejects a late ownership reference after account deletion holds the user barrier', async () => {
    const fixture = await seedResources(false, false)
    const serverId = generateId()
    await db.insert(workflowMcpServer).values({
      id: serverId,
      workspaceId: fixture.workspaceId,
      createdBy: fixture.departingId,
      name: 'Concurrent private endpoint',
      isPublic: false,
    })
    const ready = createDeferred<number>()
    const release = createDeferred<void>()
    const blocker = db.transaction(async (tx) => {
      await tx
        .select()
        .from(workflowMcpServer)
        .where(eq(workflowMcpServer.id, serverId))
        .for('update')
      const [connection] = await tx.execute<{ pid: number }>(sql`SELECT pg_backend_pid() AS pid`)
      ready.resolve(connection.pid)
      await release.promise
    })
    const blockerPid = await ready.promise
    const deletion = deleteUserAccount(fixture.departingId, { recordIdentity: false })
    let lateWrite: Promise<unknown> | undefined
    try {
      await expect
        .poll(
          async () => {
            const rows = await db.execute(
              sql`SELECT 1 FROM pg_stat_activity WHERE ${blockerPid} = ANY(pg_blocking_pids(pid))`
            )
            return rows.length
          },
          { timeout: 5000 }
        )
        .toBeGreaterThan(0)
      const tableId = generateId()
      lateWrite = db
        .insert(userTableDefinitions)
        .values({
          id: tableId,
          workspaceId: fixture.workspaceId,
          name: 'Too late table',
          schema: { columns: [] },
          createdBy: fixture.departingId,
        })
        .then(
          () => ({ inserted: true }),
          (error: unknown) => ({ error })
        )
      await expect
        .poll(
          async () => {
            const rows = await db.execute(sql`
          SELECT 1 FROM pg_stat_activity blocked
          WHERE EXISTS (SELECT 1 FROM pg_stat_activity deleting
            WHERE ${blockerPid} = ANY(pg_blocking_pids(deleting.pid))
            AND deleting.pid = ANY(pg_blocking_pids(blocked.pid)))
        `)
            return rows.length
          },
          { timeout: 5000 }
        )
        .toBeGreaterThan(0)
    } finally {
      release.resolve()
      await blocker
      await deletion
    }
    expect(await lateWrite).toMatchObject({
      error: expect.objectContaining({ cause: expect.objectContaining({ code: '23503' }) }),
    })
    await assertRetained(fixture)
  })

  it.each(['payer', 'grant'] as const)(
    'revalidates a concurrent successor %s change before revoking access',
    async (kind) => {
      const fixture = await seedResources(false)
      const ready = createDeferred<number>()
      const release = createDeferred<void>()
      const change = db.transaction(async (tx) => {
        if (kind === 'payer') {
          await tx
            .update(workspace)
            .set({ billedAccountUserId: fixture.departingId })
            .where(eq(workspace.id, fixture.workspaceId))
        } else {
          await tx
            .delete(permissions)
            .where(
              and(
                eq(permissions.entityId, fixture.workspaceId),
                eq(permissions.userId, fixture.ownerId)
              )
            )
        }
        const [connection] = await tx.execute<{ pid: number }>(sql`SELECT pg_backend_pid() AS pid`)
        ready.resolve(connection.pid)
        await release.promise
      })
      const changerPid = await ready.promise
      const removal = db.transaction((tx) =>
        revokeWorkspaceAccessTx(tx, {
          workspaceId: fixture.workspaceId,
          userId: fixture.departingId,
        })
      )
      try {
        await expect
          .poll(
            async () => {
              const rows = await db.execute(
                sql`SELECT 1 FROM pg_stat_activity WHERE ${changerPid} = ANY(pg_blocking_pids(pid))`
              )
              return rows.length
            },
            { timeout: 5000 }
          )
          .toBeGreaterThan(0)
      } finally {
        release.resolve()
        await change
      }
      expect((await removal).revoked).toBe(false)
      expect(
        await db
          .select()
          .from(userTableDefinitions)
          .where(eq(userTableDefinitions.id, fixture.tableId))
      ).toMatchObject([{ createdBy: fixture.departingId }])
      expect(
        await db
          .select()
          .from(permissions)
          .where(
            and(
              eq(permissions.entityId, fixture.workspaceId),
              eq(permissions.userId, fixture.departingId)
            )
          )
      ).toHaveLength(1)
    }
  )

  it('keeps private attachments and personal credentials private during departure and erases them with the user', async () => {
    const fixture = await seedResources(false)
    const privateChatId = generateId()
    const privateFileId = generateId()
    const credentialId = generateId()
    await db
      .insert(copilotChats)
      .values({ id: privateChatId, userId: fixture.departingId, workspaceId: fixture.workspaceId })
    await db.insert(workspaceFiles).values({
      id: privateFileId,
      key: `mothership/${privateFileId}`,
      userId: fixture.departingId,
      workspaceId: fixture.workspaceId,
      chatId: privateChatId,
      context: 'mothership',
      originalName: 'private.txt',
      contentType: 'text/plain',
      sizeBytes: 8,
    })
    await db.insert(account).values({
      id: credentialId,
      accountId: credentialId,
      providerId: 'fixture',
      userId: fixture.departingId,
      accessToken: 'synthetic-private-token',
      createdAt: new Date(),
      updatedAt: new Date(),
    })
    await db.insert(environment).values({
      id: fixture.departingId,
      userId: fixture.departingId,
      variables: { PRIVATE: 'synthetic' },
    })
    await db.transaction((tx) =>
      revokeWorkspaceAccessTx(tx, { workspaceId: fixture.workspaceId, userId: fixture.departingId })
    )
    expect(
      await db.select().from(workspaceFiles).where(eq(workspaceFiles.id, privateFileId))
    ).toMatchObject([{ userId: fixture.departingId, chatId: privateChatId }])
    expect(await db.select().from(account).where(eq(account.id, credentialId))).toMatchObject([
      { userId: fixture.departingId, accessToken: 'synthetic-private-token' },
    ])
    await deleteUserAccount(fixture.departingId, { recordIdentity: false })
    expect(
      await db.select().from(workspaceFiles).where(eq(workspaceFiles.id, privateFileId))
    ).toHaveLength(0)
    expect(
      await db.select().from(copilotChats).where(eq(copilotChats.id, privateChatId))
    ).toHaveLength(0)
    expect(await db.select().from(account).where(eq(account.id, credentialId))).toHaveLength(0)
    expect(
      await db.select().from(environment).where(eq(environment.id, fixture.departingId))
    ).toHaveLength(0)
    await assertRetained(fixture)
  })

  /** A workspace's stored secret and service accounts, one of them a Coda account a connector may use. */
  async function seedSharedCredentials(fixture: Awaited<ReturnType<typeof seedResources>>) {
    const ids = [generateId(), generateId(), generateId()]
    await db.insert(workspaceEnvironment).values({
      id: generateId(),
      workspaceId: fixture.workspaceId,
      variables: { SHARED_KEY: 'synthetic-encrypted-value' },
    })
    await db.insert(credential).values([
      {
        id: ids[0],
        workspaceId: fixture.workspaceId,
        type: 'env_workspace',
        displayName: 'SHARED_KEY',
        envKey: 'SHARED_KEY',
        createdBy: fixture.departingId,
      },
      ...['fixture-service-account', 'coda-service-account'].map((providerId, index) => ({
        id: ids[index + 1],
        workspaceId: fixture.workspaceId,
        type: 'service_account' as const,
        providerId,
        displayName: 'Shared service account',
        encryptedServiceAccountKey: 'synthetic-key',
        createdBy: fixture.departingId,
      })),
    ])
    return ids
  }

  async function creatorsOf(credentialIds: string[]) {
    const rows = await db
      .select({ createdBy: credential.createdBy })
      .from(credential)
      .where(inArray(credential.id, credentialIds))
    return rows.map((row) => row.createdBy)
  }

  it.each([
    ['after a departure', true],
    ['left by a departure before the handoff covered them', false],
  ])(
    'keeps workspace secrets and service accounts, handed to the successor, when their creator is deleted %s',
    async (_label, joined) => {
      const fixture = await seedResources(false, joined)
      const credentialIds = await seedSharedCredentials(fixture)
      if (joined) {
        await db.transaction((tx) =>
          revokeWorkspaceAccessTx(tx, {
            workspaceId: fixture.workspaceId,
            userId: fixture.departingId,
          })
        )
        expect(await creatorsOf(credentialIds)).toEqual(Array(3).fill(fixture.ownerId))
      }
      await deleteUserAccount(fixture.departingId, { recordIdentity: false })

      expect(await creatorsOf(credentialIds)).toEqual(Array(3).fill(fixture.ownerId))
      await assertRetained(fixture)
    }
  )

  it("hands a removed member's Sim links to the owner and leaves another organization's links", async () => {
    const fixture = await seedResources(false, false)
    const [organizationId, otherOrganizationId] = [generateId(), generateId()]
    const memberId = generateId()
    const [linkId, otherLinkId] = [generateId(), generateId()]
    organizationIds.push(organizationId, otherOrganizationId)
    await db.insert(organization).values(
      [organizationId, otherOrganizationId].map((id) => ({
        id,
        name: 'Sim link organization',
        slug: id,
        createdAt: new Date(),
      }))
    )
    await db.insert(member).values([
      {
        id: generateId(),
        organizationId,
        userId: fixture.ownerId,
        role: 'owner',
        createdAt: new Date(),
      },
      {
        id: memberId,
        organizationId,
        userId: fixture.departingId,
        role: 'member',
        createdAt: new Date(),
      },
    ])
    await db.insert(simLink).values(
      [
        { id: linkId, organizationId },
        { id: otherLinkId, organizationId: otherOrganizationId },
      ].map(({ id, organizationId: linkOrganizationId }) => ({
        id,
        organizationId: linkOrganizationId,
        name: 'docs',
        normalizedName: 'docs',
        url: 'https://example.test/docs',
        unlisted: true,
        restrictEdit: true,
        createdBy: fixture.departingId,
      }))
    )
    expect(
      (
        await removeUserFromOrganization({
          organizationId,
          userId: fixture.departingId,
          memberId,
          skipBillingLogic: true,
          onError: 'throw',
        })
      ).success
    ).toBe(true)
    expect(
      await db
        .select({ id: simLink.id, createdBy: simLink.createdBy })
        .from(simLink)
        .where(inArray(simLink.id, [linkId, otherLinkId]))
    ).toEqual(
      expect.arrayContaining([
        { id: linkId, createdBy: fixture.ownerId },
        { id: otherLinkId, createdBy: fixture.departingId },
      ])
    )
  })

  it("repairs a former member's leftover Sim link to the owner on account deletion", async () => {
    const fixture = await seedResources(false, false)
    const organizationId = generateId()
    const linkId = generateId()
    organizationIds.push(organizationId)
    await db.insert(organization).values({
      id: organizationId,
      name: 'Former organization',
      slug: organizationId,
      createdAt: new Date(),
    })
    await db.insert(member).values({
      id: generateId(),
      organizationId,
      userId: fixture.ownerId,
      role: 'owner',
      createdAt: new Date(),
    })
    await db.insert(simLink).values({
      id: linkId,
      organizationId,
      name: 'handbook',
      normalizedName: 'handbook',
      url: 'https://example.test/handbook',
      restrictEdit: true,
      createdBy: fixture.departingId,
    })
    await deleteUserAccount(fixture.departingId, { recordIdentity: false })
    expect(
      await db.select({ createdBy: simLink.createdBy }).from(simLink).where(eq(simLink.id, linkId))
    ).toEqual([{ createdBy: fixture.ownerId }])
    await assertRetained(fixture)
  })

  it('refuses organization-only retention without an owner successor', async () => {
    const fixture = await seedResources(false, false)
    const organizationId = generateId()
    organizationIds.push(organizationId)
    await db.insert(organization).values({
      id: organizationId,
      name: 'No successor',
      slug: organizationId,
      createdAt: new Date(),
    })
    const kbId = generateId()
    await db.insert(knowledgeBase).values({
      id: kbId,
      name: 'Stranded knowledge',
      userId: fixture.departingId,
      organizationId,
      isSearchIndex: true,
    })
    expect((await getAccountDeletionPlan(fixture.departingId)).blockers).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ message: expect.stringContaining('active organization owner') }),
      ])
    )
    await expect(deleteUserAccount(fixture.departingId, { recordIdentity: false })).rejects.toThrow(
      'active organization owner'
    )
    expect(await db.select().from(user).where(eq(user.id, fixture.departingId))).toHaveLength(1)
    expect(await db.select().from(knowledgeBase).where(eq(knowledgeBase.id, kbId))).toMatchObject([
      { userId: fixture.departingId },
    ])
  })

  it('refuses an inaccessible successor without changing ownership or access', async () => {
    const fixture = await seedResources(false)
    await db
      .delete(permissions)
      .where(
        and(eq(permissions.entityId, fixture.workspaceId), eq(permissions.userId, fixture.ownerId))
      )
    const result = await db.transaction((tx) =>
      revokeWorkspaceAccessTx(tx, {
        workspaceId: fixture.workspaceId,
        userId: fixture.departingId,
      })
    )
    expect(result.revoked).toBe(false)
    expect(
      await db
        .select()
        .from(userTableDefinitions)
        .where(eq(userTableDefinitions.id, fixture.tableId))
    ).toMatchObject([{ createdBy: fixture.departingId }])
    expect(
      await db
        .select()
        .from(permissions)
        .where(
          and(
            eq(permissions.entityId, fixture.workspaceId),
            eq(permissions.userId, fixture.departingId)
          )
        )
    ).toHaveLength(1)
    await db.delete(permissions).where(eq(permissions.userId, fixture.departingId))
    expect((await getAccountDeletionPlan(fixture.departingId)).blockers).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ message: expect.stringContaining('active billing account') }),
      ])
    )
    await expect(deleteUserAccount(fixture.departingId, { recordIdentity: false })).rejects.toThrow(
      'active billing account'
    )
    expect(await db.select().from(user).where(eq(user.id, fixture.departingId))).toHaveLength(1)
  })

  it.each(['owner', 'admin'] as const)(
    'previews the %s billing replacement without changing shared resources',
    async (replacement) => {
      const fixture = await seedResources(false, false)
      await db.insert(userStats).values([
        { id: generateId(), userId: fixture.ownerId },
        { id: generateId(), userId: fixture.departingId },
      ])
      await db
        .update(workspace)
        .set({
          billedAccountUserId: fixture.departingId,
          ...(replacement === 'admin' ? { ownerId: fixture.departingId } : {}),
        })
        .where(eq(workspace.id, fixture.workspaceId))
      const before = await db.select().from(workspace).where(eq(workspace.id, fixture.workspaceId))
      expect((await getAccountDeletionPlan(fixture.departingId)).blockers).toEqual([])
      expect(
        await db.select().from(workspace).where(eq(workspace.id, fixture.workspaceId))
      ).toEqual(before)
      expect(
        await db
          .select({ userId: knowledgeBase.userId })
          .from(knowledgeBase)
          .where(eq(knowledgeBase.id, fixture.kbId))
      ).toEqual([{ userId: fixture.departingId }])
      await deleteUserAccount(fixture.departingId, { recordIdentity: false })
      await assertRetained(fixture)
    }
  )

  it.each(['admin', 'member'] as const)(
    'uses inherited organization access for the workspace successor (%s)',
    async (role) => {
      const fixture = await seedResources(false, false)
      const organizationId = generateId()
      organizationIds.push(organizationId)
      await db
        .insert(organization)
        .values({ id: organizationId, name: 'Inherited scope', slug: organizationId })
      await db.transaction(async (tx) => {
        await tx.update(project).set({ organizationId }).where(eq(project.id, fixture.projectId))
        await tx
          .update(workspace)
          .set({ organizationId })
          .where(eq(workspace.id, fixture.workspaceId))
      })
      await db.delete(permissions).where(eq(permissions.entityId, fixture.workspaceId))
      await db.insert(member).values({
        id: generateId(),
        organizationId,
        userId: fixture.ownerId,
        role,
        createdAt: new Date(),
      })
      const plan = await getAccountDeletionPlan(fixture.departingId)
      if (role === 'member') {
        expect(plan.blockers).toEqual([
          expect.objectContaining({ message: expect.stringContaining('active billing account') }),
        ])
      } else {
        expect(plan.blockers).toEqual([])
        await deleteUserAccount(fixture.departingId, { recordIdentity: false })
        await assertRetained(fixture)
      }
    }
  )

  it('rechecks successor access after a clean preview while waiting for workspace locks', async () => {
    const fixture = await seedResources(false, false)
    expect((await getAccountDeletionPlan(fixture.departingId)).blockers).toEqual([])
    const ready = createDeferred<number>()
    const release = createDeferred<void>()
    const changing = db.transaction(async (tx) => {
      await tx.select().from(workspace).where(eq(workspace.id, fixture.workspaceId)).for('update')
      const [connection] = await tx.execute<{ pid: number }>(sql`SELECT pg_backend_pid() AS pid`)
      ready.resolve(connection.pid)
      await release.promise
      await tx.delete(permissions).where(eq(permissions.entityId, fixture.workspaceId))
    })
    const pid = await ready.promise
    const deleting = Promise.allSettled([
      deleteUserAccount(fixture.departingId, { recordIdentity: false }),
    ])
    try {
      await expect
        .poll(
          async () =>
            (
              await db.execute(
                sql`SELECT pid FROM pg_stat_activity WHERE ${pid} = ANY(pg_blocking_pids(pid))`
              )
            ).length,
          { timeout: 5000 }
        )
        .toBeGreaterThan(0)
    } finally {
      release.resolve()
      await changing
    }
    expect(await deleting).toMatchObject([
      {
        status: 'rejected',
        reason: {
          name: 'AccountDeletionBlockedError',
          message: expect.stringContaining('active billing account'),
        },
      },
    ])
    expect(
      await db.select({ id: user.id }).from(user).where(eq(user.id, fixture.departingId))
    ).toEqual([{ id: fixture.departingId }])
    expect(
      await db
        .select({ userId: knowledgeBase.userId })
        .from(knowledgeBase)
        .where(eq(knowledgeBase.id, fixture.kbId))
    ).toEqual([{ userId: fixture.departingId }])
  })

  it('rolls back handoff and access revocation together when the transaction fails', async () => {
    const fixture = await seedResources(false)
    await expect(
      db.transaction(async (tx) => {
        expect(
          (
            await revokeWorkspaceAccessTx(tx, {
              workspaceId: fixture.workspaceId,
              userId: fixture.departingId,
            })
          ).revoked
        ).toBe(true)
        await tx.execute(sql`SELECT 1 / 0`)
      })
    ).rejects.toThrow()
    expect(
      await db.select().from(workspaceFiles).where(eq(workspaceFiles.id, fixture.fileId))
    ).toMatchObject([{ userId: fixture.departingId }])
    expect(
      await db
        .select()
        .from(permissions)
        .where(
          and(
            eq(permissions.entityId, fixture.workspaceId),
            eq(permissions.userId, fixture.departingId)
          )
        )
    ).toHaveLength(1)
  })

  it.each([false, true])(
    'retains public MCP execution identity and blocks erasure (deleted=%s)',
    async (deleted) => {
      const fixture = await seedResources(false)
      const serverId = generateId()
      await db.insert(workflowMcpServer).values({
        id: serverId,
        workspaceId: fixture.workspaceId,
        createdBy: fixture.departingId,
        name: 'Retained public endpoint',
        isPublic: true,
        deletedAt: deleted ? new Date() : null,
      })
      await db.transaction((tx) =>
        revokeWorkspaceAccessTx(tx, {
          workspaceId: fixture.workspaceId,
          userId: fixture.departingId,
        })
      )
      expect(
        await db.select().from(workflowMcpServer).where(eq(workflowMcpServer.id, serverId))
      ).toMatchObject([{ createdBy: fixture.departingId, isPublic: true }])
      expect((await getAccountDeletionPlan(fixture.departingId)).blockers).toMatchObject([
        { message: expect.stringContaining('Public MCP servers') },
      ])
      await expect(
        deleteUserAccount(fixture.departingId, { recordIdentity: false })
      ).rejects.toThrow('Public MCP servers')
      expect(await db.select().from(user).where(eq(user.id, fixture.departingId))).toHaveLength(1)
      await db.delete(workflowMcpServer).where(eq(workflowMcpServer.id, serverId))
      await deleteUserAccount(fixture.departingId, { recordIdentity: false })
      await assertRetained(fixture)
    }
  )

  it.each(['public server', 'workspace key'] as const)(
    'rechecks a %s dependency activated after the deletion preview',
    async (kind) => {
      const fixture = await seedResources(false, false)
      const dependencyId = generateId()
      if (kind === 'public server') {
        await db.insert(workflowMcpServer).values({
          id: dependencyId,
          workspaceId: fixture.workspaceId,
          createdBy: fixture.departingId,
          name: 'Concurrent endpoint',
          isPublic: false,
        })
      } else {
        await db.insert(apiKey).values({
          id: dependencyId,
          workspaceId: fixture.workspaceId,
          userId: fixture.departingId,
          name: 'Concurrent key',
          key: generateId(),
          type: 'workspace',
          expiresAt: new Date(Date.now() - 60_000),
        })
      }
      const ready = createDeferred<number>()
      const activate = createDeferred<void>()
      const change = db.transaction(async (tx) => {
        if (kind === 'public server') {
          await tx
            .select()
            .from(workflowMcpServer)
            .where(eq(workflowMcpServer.id, dependencyId))
            .for('update')
        } else {
          await tx.select().from(apiKey).where(eq(apiKey.id, dependencyId)).for('update')
        }
        const [connection] = await tx.execute<{ pid: number }>(sql`SELECT pg_backend_pid() AS pid`)
        ready.resolve(connection.pid)
        await activate.promise
        if (kind === 'public server') {
          await tx
            .update(workflowMcpServer)
            .set({ isPublic: true })
            .where(eq(workflowMcpServer.id, dependencyId))
        } else {
          await tx.update(apiKey).set({ expiresAt: null }).where(eq(apiKey.id, dependencyId))
        }
      })
      const changerPid = await ready.promise
      const deletion = deleteUserAccount(fixture.departingId, { recordIdentity: false }).then(
        () => ({ deleted: true }),
        (error: unknown) => ({ error })
      )
      try {
        await expect
          .poll(
            async () => {
              const rows = await db.execute(
                sql`SELECT 1 FROM pg_stat_activity WHERE ${changerPid} = ANY(pg_blocking_pids(pid))`
              )
              return rows.length
            },
            { timeout: 5000 }
          )
          .toBeGreaterThan(0)
      } finally {
        activate.resolve()
        await change
      }
      expect(await deletion).toMatchObject({ error: expect.objectContaining({ code: 'conflict' }) })
      expect(await db.select().from(user).where(eq(user.id, fixture.departingId))).toHaveLength(1)
      if (kind === 'public server') {
        expect(
          await db.select().from(workflowMcpServer).where(eq(workflowMcpServer.id, dependencyId))
        ).toMatchObject([{ createdBy: fixture.departingId, isPublic: true }])
      } else {
        expect(await db.select().from(apiKey).where(eq(apiKey.id, dependencyId))).toMatchObject([
          { userId: fixture.departingId, expiresAt: null },
        ])
      }
    }
  )

  it('transfers private MCP metadata without rewriting public server actors', async () => {
    const fixture = await seedResources(false, false)
    const serverId = generateId()
    await db.insert(workflowMcpServer).values({
      id: serverId,
      workspaceId: fixture.workspaceId,
      createdBy: fixture.departingId,
      name: 'Retained authenticated endpoint',
      isPublic: false,
    })
    await deleteUserAccount(fixture.departingId, { recordIdentity: false })
    expect(
      await db.select().from(workflowMcpServer).where(eq(workflowMcpServer.id, serverId))
    ).toMatchObject([{ createdBy: fixture.ownerId, isPublic: false }])
    await assertRetained(fixture)
  })

  it.each(['permanent', 'future', 'expired', 'revoked'] as const)(
    'blocks only live workspace keys (%s)',
    async (state) => {
      const fixture = await seedResources(false, false)
      const keyId = generateId()
      await db.insert(apiKey).values({
        id: keyId,
        userId: fixture.departingId,
        createdBy: fixture.departingId,
        workspaceId: fixture.workspaceId,
        type: 'workspace',
        name: 'Shared key',
        key: generateId(),
        expiresAt:
          state === 'permanent'
            ? null
            : new Date(Date.now() + (state === 'expired' ? -60_000 : 60_000)),
      })
      if (state === 'revoked') await db.delete(apiKey).where(eq(apiKey.id, keyId))
      if (state === 'permanent' || state === 'future') {
        await expect(
          deleteUserAccount(fixture.departingId, { recordIdentity: false })
        ).rejects.toThrow('Workspace API keys')
        expect(await db.select().from(apiKey).where(eq(apiKey.id, keyId))).toMatchObject([
          { userId: fixture.departingId },
        ])
        await db.delete(apiKey).where(eq(apiKey.id, keyId))
      }
      await deleteUserAccount(fixture.departingId, { recordIdentity: false })
      await assertRetained(fixture)
    }
  )

  it.each([
    { currentMember: true, sizeBytes: 8 },
    { currentMember: false, sizeBytes: 8 },
    { currentMember: true, sizeBytes: 0 },
    { currentMember: false, sizeBytes: 0 },
  ])(
    'retains organization-only resources with no workspace membership (currentMember=$currentMember, size=$sizeBytes)',
    async ({ currentMember, sizeBytes }) => {
      const fixture = await seedResources(false, false)
      const organizationId = generateId()
      const memberId = generateId()
      const kbId = generateId()
      const orgFileId = generateId()
      const implicitFileId = generateId()
      const groupId = generateId()
      const providerId = generateId()
      organizationIds.push(organizationId)
      await db.insert(organization).values({
        id: organizationId,
        name: 'Shared organization',
        slug: organizationId,
        createdAt: new Date(),
      })
      await db.transaction(async (tx) => {
        await tx.update(project).set({ organizationId }).where(eq(project.id, fixture.projectId))
        await tx
          .update(workspace)
          .set({ organizationId })
          .where(eq(workspace.id, fixture.workspaceId))
      })
      await db.insert(member).values({
        id: generateId(),
        organizationId,
        userId: fixture.ownerId,
        role: 'owner',
        createdAt: new Date(),
      })
      if (currentMember)
        await db.insert(member).values({
          id: memberId,
          organizationId,
          userId: fixture.departingId,
          role: 'member',
          createdAt: new Date(),
        })
      await db.insert(knowledgeBase).values({
        id: kbId,
        organizationId,
        userId: fixture.departingId,
        isSearchIndex: true,
        name: 'Organization index',
        deletedAt: new Date(),
      })
      await db.insert(workspaceFiles).values({
        id: orgFileId,
        key: `knowledge-base/${organizationId}/${orgFileId}.txt`,
        organizationId,
        userId: fixture.departingId,
        context: 'knowledge-base',
        originalName: 'organization-index.txt',
        contentType: 'text/plain',
        sizeBytes: 8,
        deletedAt: new Date(),
      })

      await db.insert(workspaceFiles).values({
        id: implicitFileId,
        key: `workspace/${fixture.workspaceId}/${implicitFileId}.txt`,
        workspaceId: fixture.workspaceId,
        userId: fixture.departingId,
        context: 'workspace',
        originalName: 'implicit-upload.txt',
        contentType: 'text/plain',
        sizeBytes: 8,
      })
      const assertUploadHistory = async () => {
        expect(
          await db
            .select()
            .from(workspaceFileVersion)
            .where(eq(workspaceFileVersion.fileId, implicitFileId))
        ).toMatchObject([{ version: 1, source: 'upload', authorUserIds: [fixture.departingId] }])
        expect(
          await db
            .select({ userId: workspaceFiles.userId })
            .from(workspaceFiles)
            .where(eq(workspaceFiles.id, implicitFileId))
        ).toEqual([{ userId: fixture.ownerId }])
        expect(
          await db
            .select()
            .from(workspaceFileVersion)
            .where(eq(workspaceFileVersion.fileId, orgFileId))
        ).toEqual([])
      }

      await db.insert(permissionGroup).values({
        id: groupId,
        organizationId,
        name: 'Retained policy',
        createdBy: fixture.departingId,
        config: { tools: ['restricted'] },
      })
      await db.insert(ssoProvider).values({
        id: providerId,
        providerId,
        organizationId,
        userId: fixture.departingId,
        domain: `${providerId}.example.test`,
        issuer: `https://${providerId}.example.test`,
      })
      const environmentId = generateId()
      workspaceIds.push(environmentId)
      await insertWorkspaceFixture(db, {
        id: environmentId,
        name: 'Organization Project',
        ownerId: fixture.ownerId,
        billedAccountUserId: fixture.ownerId,
        organizationId,
        workspaceMode: 'organization',
      })
      const [binding] = await db.select().from(workspace).where(eq(workspace.id, environmentId))
      const projectFileId = generateId()
      projectFileIds.push(projectFileId)
      await db.insert(workspaceFiles).values({
        id: projectFileId,
        userId: fixture.departingId,
        projectId: binding.projectId,
        context: 'project',
        key: `project/${binding.projectId}/fixture`,
        originalName: 'fixture',
        contentType: 'text/plain',
        sizeBytes,
        deletedAt: new Date(),
      })
      if (currentMember)
        expect(
          (
            await removeUserFromOrganization({
              organizationId,
              userId: fixture.departingId,
              memberId,
              skipBillingLogic: true,
              onError: 'throw',
            })
          ).success
        ).toBe(true)
      if (currentMember) {
        expect(
          await db.select().from(workspaceFiles).where(eq(workspaceFiles.id, projectFileId))
        ).toMatchObject([{ userId: fixture.ownerId }])
        await assertUploadHistory()
        expect(
          await db.select().from(workspaceFiles).where(eq(workspaceFiles.id, orgFileId))
        ).toMatchObject([
          { userId: fixture.ownerId, organizationId, workspaceId: null, sizeBytes: 8 },
        ])
        expect(
          await db.select().from(knowledgeBase).where(eq(knowledgeBase.id, kbId))
        ).toMatchObject([{ userId: fixture.ownerId }])
        expect(
          await db.select().from(permissionGroup).where(eq(permissionGroup.id, groupId))
        ).toMatchObject([{ createdBy: fixture.ownerId }])
        expect(
          await db.select().from(ssoProvider).where(eq(ssoProvider.id, providerId))
        ).toMatchObject([{ userId: fixture.ownerId }])
      }
      await deleteUserAccount(fixture.departingId, { recordIdentity: false })
      expect(
        await db
          .select()
          .from(workspaceFileVersion)
          .where(eq(workspaceFileVersion.fileId, projectFileId))
      ).toMatchObject([{ version: 1, source: 'upload', authorUserIds: [fixture.departingId] }])
      expect(
        await db.select().from(workspaceFiles).where(eq(workspaceFiles.id, projectFileId))
      ).toMatchObject([{ userId: fixture.ownerId }])
      await assertUploadHistory()
      expect(
        await db.select().from(workspaceFiles).where(eq(workspaceFiles.id, orgFileId))
      ).toMatchObject([
        {
          userId: fixture.ownerId,
          organizationId,
          workspaceId: null,
          sizeBytes: 8,
          deletedAt: expect.any(Date),
        },
      ])
      expect(await db.select().from(knowledgeBase).where(eq(knowledgeBase.id, kbId))).toMatchObject(
        [{ userId: fixture.ownerId }]
      )
      expect(
        await db.select().from(permissionGroup).where(eq(permissionGroup.id, groupId))
      ).toMatchObject([{ createdBy: fixture.ownerId, config: { tools: ['restricted'] } }])
      expect(
        await db.select().from(ssoProvider).where(eq(ssoProvider.id, providerId))
      ).toMatchObject([{ userId: fixture.ownerId, providerId, organizationId }])
      await assertRetained(fixture)
    }
  )
})
