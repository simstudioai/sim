import type { Principal, SessionPrincipal } from '@sim/auth/principal'
import { db } from '@sim/db'
import {
  accessGrant,
  accessGrantItem,
  accessGrantMember,
  auditLog,
  customTools,
  member,
  organization,
  permissionGroup,
  permissionGroupWorkspace,
  permissions,
  user,
  workspace,
} from '@sim/db/schema'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { createDelegatedPrincipal } from '@sim/testing/factories/principal.factory'
import { generateId } from '@sim/utils/id'
import { toRecord } from '@sim/utils/object'
import { and, eq, inArray } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { markCopilotWorkspaceInvocation } from '@/lib/core/application/copilot-workspace-invocation'
import { NO_SECRET_AUTHORITY } from '@/lib/mothership/secret-mount-policy'
import { forkOperations } from '@/lib/workspace-forking/application/operations'
import {
  createChild,
  createdWorkspaceIds,
  principal,
  useForkSyncFixture,
  userId,
} from '@/lib/workspaces/__integration__/fork-sync.test-helpers'
import {
  forkWorkspace,
  previewWorkspaceFork,
  previewWorkspaceSync,
  syncWorkspace,
} from '@/ee/workspace-forking/application/create-and-sync'

const organizationId = generateId()
/** Owns the organization, so the fixture user is a member its groups govern. */
const ownerId = generateId()
/** A source workspace in an organization, whose permission groups govern it and its forks. */
const sourceWorkspaceId = generateId()
const toolId = generateId()
const TOOL_TITLE = 'Refund calculator'
const refused = {
  code: 'forbidden',
  detailCode: 'PERMISSION_GROUP_CAPABILITY_BLOCKED',
  message: expect.stringContaining(TOOL_TITLE),
}

async function addGroup(disableCustomTools: boolean, workspaceIds: string[] = []) {
  const id = generateId()
  await db.insert(permissionGroup).values({
    id,
    organizationId,
    name: `Group ${id}`,
    createdBy: userId,
    isDefault: workspaceIds.length === 0,
    config: { disableCustomTools },
  })
  if (workspaceIds.length === 0) return
  await db.insert(permissionGroupWorkspace).values(
    workspaceIds.map((workspaceId) => ({
      id: generateId(),
      permissionGroupId: id,
      organizationId,
      workspaceId,
    }))
  )
}

/** Gives the fixture admin custom tools everywhere in the organization. */
async function grantCustomTools() {
  const id = generateId()
  await db.insert(accessGrant).values({
    id,
    organizationId,
    name: 'Custom tools',
    reason: 'Fixture',
    appliesEverywhere: true,
    createdBy: userId,
  })
  await db
    .insert(accessGrantItem)
    .values({ id: generateId(), grantId: id, targetKey: 'feature:disableCustomTools' })
  await db.insert(accessGrantMember).values({ id: generateId(), grantId: id, userId })
}

async function fork(ids: string[], actor: Principal = principal) {
  const result = await forkWorkspace.execute({
    principal: actor,
    input: {
      workspaceId: sourceWorkspaceId,
      name: `Fork ${generateId()}`,
      copy: { customTools: ids },
    },
  })
  createdWorkspaceIds.push(result.workspace.id)
  return result.workspace.id
}

async function push(childId: string, ids: string[]) {
  return syncWorkspace.execute({
    principal,
    input: {
      workspaceId: sourceWorkspaceId,
      otherWorkspaceId: childId,
      direction: 'push',
      copyResources: { customTools: ids },
    },
  })
}

const toolTitles = async (workspaceId: string) =>
  (
    await db
      .select({ title: customTools.title })
      .from(customTools)
      .where(eq(customTools.workspaceId, workspaceId))
  ).map((tool) => tool.title)

const forkCount = async () =>
  (
    await db
      .select({ id: workspace.id })
      .from(workspace)
      .where(eq(workspace.forkedFromWorkspaceId, sourceWorkspaceId))
  ).length

describe('fork and sync honor the custom tools capability', () => {
  useForkSyncFixture()

  beforeAll(async () => {
    await db
      .insert(organization)
      .values({ id: organizationId, name: 'Fork capability fixture', slug: organizationId })
    const now = new Date()
    await db.insert(user).values({
      id: ownerId,
      name: 'Fork capability owner',
      email: `${ownerId}@workflow.test`,
      emailVerified: true,
      createdAt: now,
      updatedAt: now,
    })
    await db.insert(member).values([
      { id: generateId(), organizationId, userId: ownerId, role: 'owner' },
      { id: generateId(), organizationId, userId, role: 'member' },
    ])
    await insertWorkspaceFixture(db, {
      id: sourceWorkspaceId,
      name: 'Governed source fixture',
      ownerId: userId,
      billedAccountUserId: userId,
      organizationId,
      workspaceMode: 'organization',
      allowPersonalApiKeys: true,
    })
    createdWorkspaceIds.push(sourceWorkspaceId)
    await db.insert(permissions).values(
      [userId, ownerId].map((adminId) => ({
        id: generateId(),
        userId: adminId,
        entityType: 'workspace',
        entityId: sourceWorkspaceId,
        permissionType: 'admin' as const,
      }))
    )
    await db.insert(customTools).values({
      id: toolId,
      workspaceId: sourceWorkspaceId,
      userId,
      title: TOOL_TITLE,
      schema: { type: 'function', function: { name: 'refund', parameters: {} } },
      code: 'return 1',
    })
  })

  beforeEach(async () => {
    await db.delete(accessGrant).where(eq(accessGrant.organizationId, organizationId))
    await db.delete(permissionGroup).where(eq(permissionGroup.organizationId, organizationId))
  })

  afterAll(async () => {
    await db.delete(auditLog).where(eq(auditLog.actorId, ownerId))
    await deleteWorkspaceFixture(db, inArray(workspace.id, createdWorkspaceIds))
    await db.delete(organization).where(eq(organization.id, organizationId))
    await db.delete(user).where(eq(user.id, ownerId))
  })

  it('refuses a fork that copies custom tools, names them, and creates nothing', async () => {
    await addGroup(true)
    const before = await forkCount()

    await expect(fork([toolId])).rejects.toMatchObject(refused)
    await expect(
      previewWorkspaceFork.execute({
        principal,
        input: { workspaceId: sourceWorkspaceId, copy: { customTools: [toolId] } },
      })
    ).rejects.toMatchObject(refused)

    expect(await forkCount()).toBe(before)
    expect(await toolTitles(await fork([]))).toEqual([])
  })

  it('refuses when only one side of the copy withholds them', async () => {
    const childId = await createChild(sourceWorkspaceId)
    await addGroup(true)
    await addGroup(false, [sourceWorkspaceId])
    await expect(push(childId, [toolId])).rejects.toMatchObject(refused)
    await expect(fork([toolId])).rejects.toMatchObject(refused)
    await expect(
      previewWorkspaceFork.execute({
        principal,
        input: { workspaceId: sourceWorkspaceId, copy: { customTools: [toolId] } },
      })
    ).rejects.toMatchObject(refused)

    await db.delete(permissionGroup).where(eq(permissionGroup.organizationId, organizationId))
    await addGroup(true, [sourceWorkspaceId])
    await expect(push(childId, [toolId])).rejects.toMatchObject(refused)
    await expect(fork([toolId])).rejects.toMatchObject(refused)
  })

  it('refuses a sync that copies custom tools, and still syncs without them', async () => {
    const childId = await createChild(sourceWorkspaceId)
    await addGroup(true)

    await expect(push(childId, [toolId])).rejects.toMatchObject(refused)
    await expect(
      previewWorkspaceSync.execute({
        principal,
        input: {
          workspaceId: sourceWorkspaceId,
          otherWorkspaceId: childId,
          direction: 'push',
          copyResources: { customTools: [toolId] },
        },
      })
    ).rejects.toMatchObject(refused)
    expect(await toolTitles(childId)).toEqual([])

    expect((await push(childId, [])).blocked).toBeFalsy()
  })

  it('copies them where no group withholds them, or the admin holds a grant', async () => {
    expect(await toolTitles(await fork([toolId]))).toEqual([TOOL_TITLE])

    await addGroup(true)
    await grantCustomTools()
    expect(await toolTitles(await fork([toolId]))).toEqual([TOOL_TITLE])
    const childId = await createChild(sourceWorkspaceId)
    await push(childId, [toolId])
    expect(await toolTitles(childId)).toEqual([TOOL_TITLE])
  })

  it('does not lend the admin grant to an Assistant turn nobody is acting in', async () => {
    await addGroup(true)
    await grantCustomTools()
    const turn = (userIsActing: boolean) => {
      const delegated = createDelegatedPrincipal({
        subjectUserId: userId,
        workspaceId: sourceWorkspaceId,
        audience: 'sim:workspaces',
        userIsActing,
      })
      markCopilotWorkspaceInvocation(delegated, { ...NO_SECRET_AUTHORITY, userIsActing })
      return delegated
    }

    await expect(fork([toolId], turn(false))).rejects.toMatchObject(refused)
    expect(await toolTitles(await fork([toolId], turn(true)))).toEqual([TOOL_TITLE])
  })

  it("records the owner's exemption for a copy, and nothing for its preview", async () => {
    await addGroup(true)
    const owner: SessionPrincipal = {
      kind: 'session',
      userId: ownerId,
      sessionId: generateId(),
    }
    const recorded = async () => {
      const rows = await db
        .select({ workspaceId: auditLog.workspaceId, metadata: auditLog.metadata })
        .from(auditLog)
        .where(and(eq(auditLog.actorId, ownerId), eq(auditLog.action, 'access.exemption_used')))
      return rows
        .map(({ workspaceId, metadata }) => ({ workspaceId, ...toRecord(metadata) }))
        .filter((row) => 'restriction' in row && row.restriction === 'custom_tools.use')
    }
    const sides = (operation: string, workspaceIds: (string | null)[]) =>
      workspaceIds.map((workspaceId) => expect.objectContaining({ workspaceId, operation }))
    const expectRecorded = (expected: unknown[]) =>
      vi.waitFor(async () => {
        const rows = await recorded()
        expect(rows).toHaveLength(expected.length)
        expect(rows).toEqual(expect.arrayContaining(expected))
      })
    // A fork's new workspace is not committed yet, so its side is recorded for the organization.
    const forked = sides(forkOperations.create.id, [sourceWorkspaceId, null])

    await previewWorkspaceFork.execute({
      principal: owner,
      input: { workspaceId: sourceWorkspaceId, copy: { customTools: [toolId] } },
    })
    const childId = await fork([toolId], owner)
    expect(await toolTitles(childId)).toEqual([TOOL_TITLE])
    await expectRecorded(forked)

    const emptyChildId = await fork([], owner)
    const sync = {
      workspaceId: sourceWorkspaceId,
      otherWorkspaceId: emptyChildId,
      direction: 'push' as const,
      copyResources: { customTools: [toolId] },
    }
    const { previewFingerprint } = await previewWorkspaceSync.execute({
      principal: owner,
      input: sync,
    })
    // Applying a preview checks the copy twice, which is still one use on each side.
    await syncWorkspace.execute({
      principal: owner,
      input: { ...sync, requestId: generateId(), previewFingerprint },
    })
    await expectRecorded([
      ...forked,
      ...sides(forkOperations.sync.id, [sourceWorkspaceId, emptyChildId]),
    ])
  })
})
