/**
 * The one-off move of people named on permission groups onto access grants, against PostgreSQL,
 * with what the workspace-only resolver then decides for each person.
 */

import { db } from '@sim/db'
import {
  accessGrant,
  accessGrantItem,
  accessGrantMember,
  auditLog,
  member,
  organization,
  permissionGroup,
  permissionGroupMember,
  permissionGroupWorkspace,
  permissions,
  user,
  workspace,
} from '@sim/db/schema'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { envFlagsMock } from '@sim/testing/mocks/env-flags.mock'
import { generateId } from '@sim/utils/id'
import { eq, inArray } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/core/config/env-flags', () => ({ ...envFlagsMock, isAccessControlEnabled: true }))

import {
  resolvePersonalKeyAccess,
  resolveWorkspaceGroup,
} from '@/lib/permission-groups/resolve.server'
import {
  migrateOrganization,
  needsMigration,
  type Options,
} from '@/scripts/migrate-permission-group-members'

const organizationId = generateId()
const [sandboxWorkspaceId, sharedWorkspaceId] = [generateId(), generateId()]
const [namedId, creatorId, colleagueId, adminId] = [
  generateId(),
  generateId(),
  generateId(),
  generateId(),
]
const people = [namedId, creatorId, colleagueId, adminId]
const groupIds = {
  basic: generateId(),
  existing: generateId(),
  sandbox: generateId(),
  creators: generateId(),
}

const options = (overrides: Partial<Options> = {}): Options => ({
  organizationId,
  decisions: new Map(),
  acceptedGrants: new Set(),
  apply: false,
  ...overrides,
})

async function seed() {
  const now = new Date()
  await db.insert(user).values(
    people.map((id) => ({
      id,
      name: 'Group member move fixture',
      email: `${id}@group-member-move.test`,
      emailVerified: true,
      createdAt: now,
      updatedAt: now,
    }))
  )
  await db.insert(organization).values({
    id: organizationId,
    name: 'Group member move fixture',
    slug: organizationId,
    createdAt: now,
    updatedAt: now,
  })
  /** `adminId` exists as a user only; a test makes them an admin of the organization. */
  await db.insert(member).values(
    [namedId, creatorId, colleagueId].map((userId) => ({
      id: generateId(),
      userId,
      organizationId,
      role: 'member',
      createdAt: now,
    }))
  )
  await insertWorkspaceFixture(
    db,
    [sandboxWorkspaceId, sharedWorkspaceId].map((id) => ({
      id,
      name: 'Group member move fixture',
      ownerId: colleagueId,
      billedAccountUserId: colleagueId,
      organizationId,
      workspaceMode: 'organization' as const,
    }))
  )
  await db.insert(permissions).values(
    [namedId, creatorId, colleagueId].flatMap((userId) =>
      [sandboxWorkspaceId, sharedWorkspaceId].map((entityId) => ({
        id: generateId(),
        userId,
        entityType: 'workspace',
        entityId,
        permissionType: 'write' as const,
      }))
    )
  )
  /** The shape production holds: oldest first, so the restrictive named group predates the open one. */
  await db.insert(permissionGroup).values([
    {
      id: groupIds.sandbox,
      organizationId,
      createdBy: colleagueId,
      name: 'Sandbox',
      isDefault: false,
      config: { allowedModelProviders: ['anthropic'], hideApiKeysTab: true },
      createdAt: new Date(now.getTime() - 3000),
    },
    {
      id: groupIds.basic,
      organizationId,
      createdBy: colleagueId,
      name: 'Basic',
      isDefault: true,
      membershipMode: 'explicit',
      config: { hideApiKeysTab: true },
      createdAt: new Date(now.getTime() - 2000),
    },
    {
      id: groupIds.existing,
      organizationId,
      createdBy: colleagueId,
      name: 'Existing',
      isDefault: false,
      config: {},
      createdAt: new Date(now.getTime() - 1000),
    },
    {
      id: groupIds.creators,
      organizationId,
      createdBy: colleagueId,
      name: 'Creators',
      isDefault: false,
      config: { allowSearchApi: true },
      createdAt: now,
    },
  ])
  await db.insert(permissionGroupWorkspace).values([
    {
      id: generateId(),
      permissionGroupId: groupIds.sandbox,
      workspaceId: sandboxWorkspaceId,
      organizationId,
    },
    {
      id: generateId(),
      permissionGroupId: groupIds.existing,
      workspaceId: sandboxWorkspaceId,
      organizationId,
    },
    {
      id: generateId(),
      permissionGroupId: groupIds.existing,
      workspaceId: sharedWorkspaceId,
      organizationId,
    },
  ])
  await db.insert(permissionGroupMember).values([
    { id: generateId(), permissionGroupId: groupIds.sandbox, organizationId, userId: namedId },
    { id: generateId(), permissionGroupId: groupIds.creators, organizationId, userId: creatorId },
    { id: generateId(), permissionGroupId: groupIds.basic, organizationId, userId: colleagueId },
  ])
}

async function governorOf(workspaceId: string) {
  return (await resolveWorkspaceGroup(organizationId, workspaceId))?.groupName
}

describe('moving the people named on permission groups onto grants', () => {
  beforeEach(seed)

  afterEach(async () => {
    await db.delete(auditLog).where(inArray(auditLog.resourceId, Object.values(groupIds)))
    await db.delete(accessGrant).where(eq(accessGrant.organizationId, organizationId))
    await deleteWorkspaceFixture(db, inArray(workspace.id, [sandboxWorkspaceId, sharedWorkspaceId]))
    await db.delete(organization).where(eq(organization.id, organizationId))
    await db.delete(user).where(inArray(user.id, people))
  })

  it('writes nothing until every group with people and workspaces is decided and every widening accepted', async () => {
    const dryRun = await migrateOrganization(organizationId, options({ apply: true }))
    expect(dryRun.applied).toBe(false)
    expect(dryRun.blockers.join(' ')).toContain(`--decide=${groupIds.sandbox}`)
    expect(dryRun.blockers.join(' ')).toContain(`--accept-grant=${groupIds.creators}`)
    const sandbox = dryRun.decisions.find(({ group }) => group.id === groupIds.sandbox)
    /** Today the named person has Sandbox and the other two have Existing in that workspace. */
    expect(sandbox?.moves.workspaces).toEqual([
      expect.objectContaining({ people: 2, from: 'Existing', to: 'Sandbox' }),
    ])
    expect(sandbox?.moves.release).toEqual([
      expect.objectContaining({ people: 1, from: 'Sandbox', to: 'Existing' }),
    ])
    expect(
      await db.select().from(accessGrant).where(eq(accessGrant.organizationId, organizationId))
    ).toEqual([])
    expect(
      await db
        .select({ id: permissionGroupMember.id })
        .from(permissionGroupMember)
        .where(eq(permissionGroupMember.organizationId, organizationId))
    ).toHaveLength(3)
  })

  it('applies a restriction to everyone in its workspaces and carries account access over as a grant', async () => {
    const result = await migrateOrganization(
      organizationId,
      options({
        apply: true,
        decisions: new Map([[groupIds.sandbox, 'workspaces']]),
        acceptedGrants: new Set([groupIds.creators]),
      })
    )
    expect(result.blockers).toEqual([])
    expect(result.applied).toBe(true)

    expect(await governorOf(sandboxWorkspaceId)).toBe('Sandbox')
    expect(await governorOf(sharedWorkspaceId)).toBe('Existing')

    const [grant] = await db
      .select({
        id: accessGrant.id,
        name: accessGrant.name,
        everywhere: accessGrant.appliesEverywhere,
      })
      .from(accessGrant)
      .where(eq(accessGrant.organizationId, organizationId))
    expect(grant).toMatchObject({ name: 'Creators (people)', everywhere: true })
    const items = await db
      .select({ key: accessGrantItem.targetKey })
      .from(accessGrantItem)
      .where(eq(accessGrantItem.grantId, grant.id))
    expect(items.map(({ key }) => key).sort()).toEqual(['api:search', 'feature:hideApiKeysTab'])
    const named = await db
      .select({ userId: accessGrantMember.userId })
      .from(accessGrantMember)
      .where(eq(accessGrantMember.grantId, grant.id))
    expect(named).toEqual([{ userId: creatorId }])

    /** What the named group gave at account level carries over, and to nobody else. */
    expect(await resolvePersonalKeyAccess(creatorId, organizationId)).toMatchObject({
      searchApiGranted: true,
      generalScopesGranted: true,
    })
    expect(await resolvePersonalKeyAccess(colleagueId, organizationId)).toMatchObject({
      searchApiGranted: false,
      generalScopesGranted: false,
    })

    /** Only the list both releases would read differently is cleared. */
    const stillListed = await db
      .select({ groupId: permissionGroupMember.permissionGroupId })
      .from(permissionGroupMember)
      .where(eq(permissionGroupMember.organizationId, organizationId))
    expect(stillListed.map(({ groupId }) => groupId).sort()).toEqual(
      [groupIds.basic, groupIds.creators].sort()
    )
    expect(needsMigration(await migrateOrganization(organizationId, options()))).toBe(false)

    const history = await db
      .select({
        resourceId: auditLog.resourceId,
        actorName: auditLog.actorName,
        description: auditLog.description,
      })
      .from(auditLog)
      .where(inArray(auditLog.resourceId, Object.values(groupIds)))
    expect(history.map(({ resourceId }) => resourceId).sort()).toEqual(
      [groupIds.existing, groupIds.sandbox].sort()
    )
    expect(history.every(({ actorName }) => actorName === 'Permission group migration')).toBe(true)
    expect(history.find(({ resourceId }) => resourceId === groupIds.existing)?.description).toBe(
      'Permission group "Existing" stopped listing 1 workspace now listed by "Sandbox"'
    )
  })

  it('adds people named since to the grant an earlier run made, and logs that run too', async () => {
    const decided = options({
      apply: true,
      decisions: new Map([[groupIds.sandbox, 'workspaces']]),
      acceptedGrants: new Set([groupIds.creators]),
    })
    await migrateOrganization(organizationId, decided)
    await db.insert(permissionGroupMember).values({
      id: generateId(),
      permissionGroupId: groupIds.creators,
      organizationId,
      userId: colleagueId,
    })

    const again = await migrateOrganization(organizationId, decided)
    expect(again.blockers).toEqual([])
    expect(again.grants.map(({ people }) => people)).toEqual([[colleagueId]])
    expect(again.applied).toBe(true)

    const grants = await db
      .select({ id: accessGrant.id })
      .from(accessGrant)
      .where(eq(accessGrant.organizationId, organizationId))
    expect(grants).toHaveLength(1)
    const onGrant = await db
      .select({ userId: accessGrantMember.userId })
      .from(accessGrantMember)
      .where(eq(accessGrantMember.grantId, grants[0].id))
    expect(onGrant.map(({ userId }) => userId).sort()).toEqual([creatorId, colleagueId].sort())
    expect(await resolvePersonalKeyAccess(colleagueId, organizationId)).toMatchObject({
      searchApiGranted: true,
      generalScopesGranted: true,
    })
    const history = await db
      .select({ description: auditLog.description })
      .from(auditLog)
      .where(eq(auditLog.resourceId, grants[0].id))
    expect(history).toHaveLength(2)
  })

  it('adds no one to a grant that has since gained other items', async () => {
    const decided = options({
      apply: true,
      decisions: new Map([[groupIds.sandbox, 'workspaces']]),
      acceptedGrants: new Set([groupIds.creators]),
    })
    await migrateOrganization(organizationId, decided)
    const [grant] = await db
      .select({ id: accessGrant.id })
      .from(accessGrant)
      .where(eq(accessGrant.organizationId, organizationId))
    const [item] = await db
      .select()
      .from(accessGrantItem)
      .where(eq(accessGrantItem.grantId, grant.id))
      .limit(1)
    await db
      .insert(accessGrantItem)
      .values({ ...item, id: generateId(), targetKey: 'feature:hideTablesTab' })
    await db.insert(permissionGroupMember).values({
      id: generateId(),
      permissionGroupId: groupIds.creators,
      organizationId,
      userId: colleagueId,
    })

    const again = await migrateOrganization(organizationId, decided)
    expect(again.applied).toBe(false)
    expect(again.blockers.join(' ')).toContain('no longer gives exactly this access')
    const onGrant = await db
      .select({ userId: accessGrantMember.userId })
      .from(accessGrantMember)
      .where(eq(accessGrantMember.grantId, grant.id))
    expect(onGrant).toEqual([{ userId: creatorId }])
  })

  it('releases a group so its people get what everyone else in the workspace gets', async () => {
    const result = await migrateOrganization(
      organizationId,
      options({
        apply: true,
        decisions: new Map([[groupIds.sandbox, 'release']]),
        acceptedGrants: new Set([groupIds.creators]),
      })
    )
    expect(result.applied).toBe(true)
    expect(await governorOf(sandboxWorkspaceId)).toBe('Existing')
    expect(
      await db
        .select({ id: permissionGroupWorkspace.id })
        .from(permissionGroupWorkspace)
        .where(eq(permissionGroupWorkspace.permissionGroupId, groupIds.sandbox))
    ).toEqual([])
  })
  it('counts an admin who reaches a hiding workspace by role, without a permissions row, as widened', async () => {
    await db.insert(member).values({
      id: generateId(),
      userId: adminId,
      organizationId,
      role: 'admin',
      createdAt: new Date(),
    })
    await db.insert(permissionGroupMember).values({
      id: generateId(),
      permissionGroupId: groupIds.creators,
      organizationId,
      userId: adminId,
    })
    const plan = await migrateOrganization(
      organizationId,
      options({ decisions: new Map([[groupIds.sandbox, 'workspaces']]) })
    )
    const creators = plan.grants.find(({ group }) => group.id === groupIds.creators)
    expect(creators?.widened).toEqual([{ workspaceId: sandboxWorkspaceId, people: 2 }])
  })

  it('creates no grant for a group whose named people have all left the organization', async () => {
    await db.delete(member).where(eq(member.userId, creatorId))
    const result = await migrateOrganization(
      organizationId,
      options({ apply: true, decisions: new Map([[groupIds.sandbox, 'workspaces']]) })
    )
    expect(result.applied).toBe(true)
    expect(
      await db.select().from(accessGrant).where(eq(accessGrant.organizationId, organizationId))
    ).toEqual([])
  })

  it('reports an organization whose workspace two groups list even when no group names anyone', async () => {
    await db
      .delete(permissionGroupMember)
      .where(eq(permissionGroupMember.organizationId, organizationId))
    await db
      .update(permissionGroup)
      .set({ membershipMode: 'inherit' })
      .where(eq(permissionGroup.organizationId, organizationId))
    const plan = await migrateOrganization(organizationId, options())
    expect(needsMigration(plan)).toBe(true)
    expect(plan.blockers.join(' ')).toContain(`Workspace ${sandboxWorkspaceId} would be listed by`)
  })
})
