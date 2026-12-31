import { db } from '@sim/db'
import {
  copilotChats,
  folder,
  member,
  organization,
  permissionGroup,
  permissionGroupWorkspace,
  permissions,
  user,
  userTableDefinitions,
  workflow,
  workspace,
} from '@sim/db/schema'
import { insertAccessGrantFixture } from '@sim/db/testing/access-grant-fixtures'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { createSessionPrincipal } from '@sim/testing/factories/principal.factory'
import { envFlagsMock } from '@sim/testing/mocks/env-flags.mock'
import { generateId } from '@sim/utils/id'
import { inArray } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/core/config/env-flags', () => ({ ...envFlagsMock, isAccessControlEnabled: true }))

import { OrganizationMembershipNotFoundError } from '@/lib/core/application/organization-authorization'
import { searchOrganizationMentionsUseCase } from '@/lib/mothership/chat/application/search-organization-mentions'
import { ORGANIZATION_MENTION_LIMIT } from '@/lib/mothership/chat/organization-mentions'

/**
 * The organization `@` menu searches every workspace in one read, so that read alone decides what
 * a person can attach. These pin it to the workspaces their own list shows in this organization,
 * to the families the group governing each allows them, grants included, and to a bounded, ranked
 * page.
 */
const organizationId = generateId()
const otherOrganizationId = generateId()
const adminId = generateId()
const memberId = generateId()
const grantedMemberId = generateId()
const outsiderId = generateId()
const ownerId = generateId()
const userIds = [adminId, memberId, grantedMemberId, outsiderId, ownerId]

const granted = generateId()
const restricted = generateId()
const ungranted = generateId()
const archived = generateId()
const foreign = generateId()
const workspaceIds = [granted, restricted, ungranted, archived, foreign]
const workspaceNames: Record<string, string> = {
  [granted]: 'Granted',
  [restricted]: 'Restricted',
  [ungranted]: 'Ungranted',
  [archived]: 'Archived',
  [foreign]: 'Foreign',
}

const contractorsGroupId = generateId()
const defaultGroupId = generateId()

function searchAs(userId: string, query: string) {
  return searchOrganizationMentionsUseCase.execute({
    principal: createSessionPrincipal({ userId, sessionId: generateId() }),
    input: { organizationId, query },
  })
}

function itemsOf(result: Awaited<ReturnType<typeof searchAs>>, type: string) {
  return result.items.filter((item) => item.type === type)
}

beforeAll(async () => {
  const now = new Date()
  await db.insert(user).values(
    userIds.map((id) => ({
      id,
      name: 'Organization mentions fixture',
      email: `${id}@organization-mentions.test`,
      emailVerified: true,
      createdAt: now,
      updatedAt: now,
    }))
  )
  await db.insert(organization).values([
    {
      id: organizationId,
      name: 'Mentions org',
      slug: `mentions-${organizationId}`,
      createdAt: now,
    },
    {
      id: otherOrganizationId,
      name: 'Other org',
      slug: `mentions-${otherOrganizationId}`,
      createdAt: now,
    },
  ])
  await db.insert(member).values([
    { id: generateId(), userId: adminId, organizationId, role: 'admin', createdAt: now },
    { id: generateId(), userId: memberId, organizationId, role: 'member', createdAt: now },
    { id: generateId(), userId: grantedMemberId, organizationId, role: 'member', createdAt: now },
    { id: generateId(), userId: ownerId, organizationId, role: 'owner', createdAt: now },
  ])
  await insertWorkspaceFixture(
    db,
    workspaceIds.map((id) => ({
      id,
      name: workspaceNames[id],
      ownerId,
      billedAccountUserId: ownerId,
      organizationId: id === foreign ? otherOrganizationId : organizationId,
      ...(id === archived ? { archivedAt: now } : {}),
    }))
  )
  await db.insert(permissions).values(
    [memberId, grantedMemberId].flatMap((userId) =>
      [granted, restricted, archived, foreign].map((entityId) => ({
        id: generateId(),
        userId,
        entityType: 'workspace',
        entityId,
        permissionType: 'write' as const,
      }))
    )
  )

  await db.insert(permissionGroup).values([
    {
      id: defaultGroupId,
      organizationId,
      name: 'Everyone',
      createdBy: ownerId,
      isDefault: true,
      config: { allowedIntegrations: ['slack_v2', 'github_v3'] },
    },
    {
      id: contractorsGroupId,
      organizationId,
      name: 'Contractors',
      createdBy: ownerId,
      config: { hideTablesTab: true, allowedIntegrations: ['slack_v2', 'gmail_v2'] },
    },
  ])
  await db.insert(permissionGroupWorkspace).values({
    id: generateId(),
    permissionGroupId: contractorsGroupId,
    workspaceId: restricted,
    organizationId,
  })
  await insertAccessGrantFixture(db, {
    organizationId,
    userIds: [grantedMemberId],
    itemKeys: ['feature:hideTablesTab', 'integration:github_v3'],
    workspaceIds: [restricted],
  })

  await db.insert(workflow).values([
    ...workspaceIds.map((workspaceId) => ({
      id: generateId(),
      userId: ownerId,
      workspaceId,
      name: `fixture flow ${workspaceNames[workspaceId]}`,
      lastSynced: now,
      createdAt: now,
      updatedAt: now,
    })),
    {
      id: generateId(),
      userId: ownerId,
      workspaceId: granted,
      name: 'fixture flow archived',
      lastSynced: now,
      createdAt: now,
      updatedAt: now,
      archivedAt: now,
    },
    {
      id: generateId(),
      userId: ownerId,
      workspaceId: granted,
      name: 'bulk first by name',
      lastSynced: now,
      createdAt: now,
      updatedAt: new Date(now.getTime() - 86_400_000),
    },
    ...Array.from({ length: ORGANIZATION_MENTION_LIMIT + 2 }, (_, index) => ({
      id: generateId(),
      userId: ownerId,
      workspaceId: granted,
      name: `has bulk ${index}`,
      lastSynced: now,
      createdAt: now,
      updatedAt: new Date(now.getTime() - index * 1_000),
    })),
  ])
  await db.insert(userTableDefinitions).values(
    [granted, restricted].map((workspaceId) => ({
      id: generateId(),
      workspaceId,
      name: `fixture table ${workspaceNames[workspaceId]}`,
      createdBy: ownerId,
      schema: { columns: [] },
    }))
  )
  await db.insert(folder).values({
    id: generateId(),
    resourceType: 'table',
    name: 'fixture table folder',
    userId: ownerId,
    workspaceId: restricted,
  })
  await db.insert(copilotChats).values([
    {
      id: generateId(),
      userId: memberId,
      workspaceId: granted,
      type: 'mothership',
      title: 'fixture chat mine',
    },
    {
      id: generateId(),
      userId: ownerId,
      workspaceId: granted,
      type: 'mothership',
      title: 'fixture chat theirs',
    },
    {
      id: generateId(),
      userId: memberId,
      workspaceId: granted,
      type: 'mothership',
      title: null,
      updatedAt: new Date(now.getTime() - 60_000),
    },
  ])
}, 30_000)

afterAll(async () => {
  await db.delete(permissions).where(inArray(permissions.userId, userIds))
  await db.delete(member).where(inArray(member.userId, userIds))
  await deleteWorkspaceFixture(db, inArray(workspace.id, workspaceIds))
  await db
    .delete(organization)
    .where(inArray(organization.id, [organizationId, otherOrganizationId]))
  await db.delete(user).where(inArray(user.id, userIds))
})

describe('searchOrganizationMentionsUseCase', () => {
  it('gives a member the live things of the organization workspaces they can open', async () => {
    const result = await searchAs(memberId, 'FIXTURE')

    expect(
      itemsOf(result, 'workflow').map(({ name, workspaceName }) => ({ name, workspaceName }))
    ).toEqual(
      expect.arrayContaining([
        { name: 'fixture flow Granted', workspaceName: 'Granted' },
        { name: 'fixture flow Restricted', workspaceName: 'Restricted' },
      ])
    )
    expect(itemsOf(result, 'workflow')).toHaveLength(2)
    expect(itemsOf(result, 'task').map(({ name }) => name)).toEqual(['fixture chat mine'])
  })

  it('gives an organization admin every active workspace, and never another organization', async () => {
    const result = await searchAs(adminId, 'fixture flow')

    expect(new Set(itemsOf(result, 'workflow').map(({ workspaceId }) => workspaceId))).toEqual(
      new Set([granted, restricted, ungranted])
    )
  })

  it('refuses someone outside the organization', async () => {
    await expect(searchAs(outsiderId, '')).rejects.toBeInstanceOf(
      OrganizationMembershipNotFoundError
    )
  })

  it('leaves out tables and their folders where the group withholds them and no grant lifts it', async () => {
    const forMember = await searchAs(memberId, 'fixture table')
    const forGranted = await searchAs(grantedMemberId, 'fixture table')

    expect(itemsOf(forMember, 'table').map(({ workspaceId }) => workspaceId)).toEqual([granted])
    expect(itemsOf(forMember, 'folder')).toEqual([])
    expect(new Set(itemsOf(forGranted, 'table').map(({ workspaceId }) => workspaceId))).toEqual(
      new Set([granted, restricted])
    )
    expect(itemsOf(forGranted, 'folder')).toEqual([
      expect.objectContaining({ folderType: 'table', workspaceId: restricted }),
    ])
  })

  it('offers only the integrations every workspace the caller can open allows, and an organization admin all of them', async () => {
    const forMember = await searchAs(memberId, '')
    const forGranted = await searchAs(grantedMemberId, '')
    const forAdmin = await searchAs(adminId, '')

    expect(forMember.allowedIntegrations).toEqual(['slack_v2'])
    expect(forGranted.allowedIntegrations?.sort()).toEqual(['github_v3', 'slack_v2'])
    expect(forAdmin.allowedIntegrations).toBeNull()
  })

  it('ranks names starting with the query first, then the most recent, up to the limit', async () => {
    const result = await searchAs(memberId, 'bulk')

    expect(itemsOf(result, 'workflow').map(({ name }) => name)).toEqual([
      'bulk first by name',
      ...Array.from({ length: ORGANIZATION_MENTION_LIMIT - 1 }, (_, index) => `has bulk ${index}`),
    ])
  })

  it('lists the most recent first for an empty query, an untitled chat in its place', async () => {
    const result = await searchAs(memberId, '')

    expect(itemsOf(result, 'task').map(({ name }) => name)).toEqual([
      'fixture chat mine',
      'New chat',
    ])
  })
})
