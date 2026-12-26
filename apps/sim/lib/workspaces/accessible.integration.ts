/**
 * Reads that filter by the workspaces a person can access, against real PostgreSQL with an
 * organization admin who reaches one member workspace per member: the access subquery returns
 * exactly the workspaces the row reader does, and each read sends the same statements, with the
 * same handful of bound values, whether the organization has two workspaces or 2000. Chat's
 * organization workspace list pages in the database the same way.
 */
import { envFlagsMock } from '@sim/testing/mocks/env-flags.mock'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

/** Self-hosted with Access Control on, so permission groups govern without a subscription. */
vi.mock('@/lib/core/config/env-flags', () => ({ ...envFlagsMock, isAccessControlEnabled: true }))

import { db } from '@sim/db'
import {
  invitation,
  invitationWorkspaceGrant,
  member,
  organization,
  permissionGroup,
  permissionGroupWorkspace,
  permissions,
  project,
  user,
  workspace,
} from '@sim/db/schema'
import { captureQueries, captureStatements } from '@sim/db/testing/statements'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { createPersonalApiKeyPrincipal } from '@sim/testing/factories/principal.factory'
import { generateId } from '@sim/utils/id'
import { inArray } from 'drizzle-orm'
import { listInvitationsForWorkspaces } from '@/lib/invitations/core'
import type { SettingsContext } from '@/lib/mothership/application/settings-context'
import {
  projectSettingsWorkspace,
  type SettingsPage,
  settingsPage,
} from '@/lib/mothership/tools/server/settings-collections'
import { settingsOperations } from '@/lib/mothership/tools/server/settings-operations'
import { listPermissionGroupWorkspaces } from '@/lib/permission-groups/application/use-cases'
import { listWorkflowsForUser } from '@/lib/workflows/queries'
import { resolveWorkflowIdForUser } from '@/lib/workflows/utils'
import { listPublicWorkspaces } from '@/lib/workspaces/application/list-public-workspaces'
import {
  accessibleWorkspaceIdsQuery,
  listAccessibleWorkspaceRowsForUser,
  listAdministeredWorkspaceIds,
  type WorkspaceScope,
} from '@/lib/workspaces/utils'

const MEMBER_WORKSPACES = 2000

const bigOrganizationId = generateId()
const smallOrganizationId = generateId()
const foreignOrganizationId = generateId()
const bigAdminId = generateId()
const smallAdminId = generateId()
const memberId = generateId()
const externalId = generateId()
const memberUserIds = Array.from({ length: MEMBER_WORKSPACES }, () => generateId())
const memberWorkspaceIds = memberUserIds.map(() => generateId())
const teamWorkspaceId = generateId()
const archivedWorkspaceId = generateId()
const retiredWorkspaceId = generateId()
const noPersonalKeysWorkspaceId = generateId()
const foreignWorkspaceId = generateId()
const smallWorkspaceIds = [generateId(), generateId()]
const governedWorkspaceId = memberWorkspaceIds[0]
const invitedWorkspaceIds = [
  teamWorkspaceId,
  retiredWorkspaceId,
  foreignWorkspaceId,
  smallWorkspaceIds[0],
]
const fixtureWorkspaceIds = [
  teamWorkspaceId,
  archivedWorkspaceId,
  retiredWorkspaceId,
  noPersonalKeysWorkspaceId,
  foreignWorkspaceId,
  ...smallWorkspaceIds,
]
const userIds = [bigAdminId, smallAdminId, memberId, externalId, ...memberUserIds]
const invitationIds = invitedWorkspaceIds.map(() => generateId())

/** Bound values in one statement: an id list read back from the database shows up here. */
const boundValues = (statement: string) => statement.match(/\$\d+/g)?.length ?? 0

/** The statements `run` sends, and the most bound values any one of them carries. */
async function cost(run: () => Promise<unknown>) {
  const statements = await captureStatements(db, run)
  return { count: statements.length, maxBound: Math.max(0, ...statements.map(boundValues)) }
}

/** How many rows the statements `run` sends return, read back by running each one again. */
async function rowsRead(run: () => Promise<unknown>) {
  let rows = 0
  for (const { query, params } of await captureQueries(db, run)) {
    if (!/^\s*select\b/i.test(query)) throw new Error('Expected only reads')
    rows += (await db.$client.unsafe(query, params)).length
  }
  return rows
}

/** Chat acting for `userId` in its organization's settings. */
function organizationChat(userId: string, organizationId: string): SettingsContext {
  return {
    scope: 'organization',
    organizationId,
    principal: {
      kind: 'organization_delegated',
      serviceId: 'copilot',
      userIsActing: true,
      subjectUserId: userId,
      organizationId,
      audience: 'sim:settings',
      delegationId: generateId(),
      issuedAt: new Date(Date.now() - 1_000),
      expiresAt: new Date(Date.now() + 60_000),
      resourceScope: { chatId: generateId() },
    },
  }
}

async function accessibleIds(
  userId: string,
  scope: WorkspaceScope,
  options?: { adminOnly?: boolean; organizationId?: string }
) {
  const rows = await accessibleWorkspaceIdsQuery(userId, scope, options)
  return new Set(rows.map(({ id }) => id))
}

describe('reads bounded by accessible workspaces in PostgreSQL', () => {
  beforeAll(async () => {
    const now = new Date()
    await db.insert(user).values(
      userIds.map((id) => ({
        id,
        name: 'Accessible workspaces fixture',
        email: `${id}@accessible-workspaces.test`,
        emailVerified: true,
        createdAt: now,
        updatedAt: now,
      }))
    )
    await db.insert(organization).values(
      [bigOrganizationId, smallOrganizationId, foreignOrganizationId].map((id) => ({
        id,
        name: 'Accessible workspaces fixture',
        slug: id,
        memberWorkspacesEnabled: true,
      }))
    )
    await db.insert(member).values([
      { id: generateId(), organizationId: bigOrganizationId, userId: bigAdminId, role: 'admin' },
      {
        id: generateId(),
        organizationId: smallOrganizationId,
        userId: smallAdminId,
        role: 'owner',
      },
      { id: generateId(), organizationId: bigOrganizationId, userId: memberId, role: 'member' },
      ...memberUserIds.map((userId) => ({
        id: generateId(),
        organizationId: bigOrganizationId,
        userId,
        role: 'member',
      })),
    ])
    const organizationWorkspace = (organizationId: string, ownerId: string) => ({
      organizationId,
      ownerId,
      billedAccountUserId: ownerId,
      workspaceMode: 'organization' as const,
    })
    await insertWorkspaceFixture(db, [
      {
        id: teamWorkspaceId,
        name: 'Team',
        ...organizationWorkspace(bigOrganizationId, bigAdminId),
      },
      {
        id: archivedWorkspaceId,
        name: 'Archived',
        archivedAt: now,
        ...organizationWorkspace(bigOrganizationId, bigAdminId),
      },
      {
        id: retiredWorkspaceId,
        name: 'Retired',
        retiredAt: now,
        ...organizationWorkspace(bigOrganizationId, bigAdminId),
      },
      {
        id: noPersonalKeysWorkspaceId,
        name: 'No personal keys',
        allowPersonalApiKeys: false,
        ...organizationWorkspace(bigOrganizationId, bigAdminId),
      },
      {
        id: foreignWorkspaceId,
        name: 'Elsewhere',
        ...organizationWorkspace(foreignOrganizationId, externalId),
      },
      ...smallWorkspaceIds.map((id) => ({
        id,
        name: 'Small',
        ...organizationWorkspace(smallOrganizationId, smallAdminId),
      })),
    ])
    await db.insert(project).values(
      memberWorkspaceIds.map((id, index) => ({
        id,
        name: 'Member workspace',
        ownerId: memberUserIds[index],
        organizationId: bigOrganizationId,
      }))
    )
    await db.insert(workspace).values(
      memberWorkspaceIds.map((id, index) => ({
        id,
        name: `Member workspace ${index}`,
        projectId: id,
        memberUserId: memberUserIds[index],
        ...organizationWorkspace(bigOrganizationId, memberUserIds[index]),
      }))
    )
    const grant = (
      userId: string,
      entityId: string,
      permissionType: 'admin' | 'write' | 'read'
    ) => ({
      id: generateId(),
      userId,
      entityType: 'workspace',
      entityId,
      permissionType,
    })
    await db
      .insert(permissions)
      .values([
        ...memberWorkspaceIds.map((id, index) => grant(memberUserIds[index], id, 'admin')),
        grant(bigAdminId, teamWorkspaceId, 'admin'),
        grant(bigAdminId, foreignWorkspaceId, 'read'),
        grant(smallAdminId, foreignWorkspaceId, 'read'),
        grant(memberId, teamWorkspaceId, 'read'),
        grant(memberId, archivedWorkspaceId, 'admin'),
        grant(memberId, retiredWorkspaceId, 'admin'),
        grant(externalId, teamWorkspaceId, 'write'),
        grant(externalId, foreignWorkspaceId, 'admin'),
      ])
    /** A workspace group that withholds personal API keys in one member workspace. */
    const groupId = generateId()
    await db.insert(permissionGroup).values({
      id: groupId,
      organizationId: bigOrganizationId,
      name: 'No personal keys',
      config: { disablePersonalApiKeys: true },
      createdBy: bigAdminId,
    })
    await db.insert(permissionGroupWorkspace).values({
      id: generateId(),
      permissionGroupId: groupId,
      workspaceId: governedWorkspaceId,
      organizationId: bigOrganizationId,
    })
    const expiresAt = new Date(now.getTime() + 86_400_000)
    await db.insert(invitation).values(
      invitationIds.map((id, index) => ({
        id,
        kind: 'workspace' as const,
        email: `invitee-${index}-${id}@accessible-workspaces.test`,
        inviterId: bigAdminId,
        organizationId: null,
        role: 'member',
        token: generateId(),
        status: 'pending' as const,
        expiresAt,
      }))
    )
    await db.insert(invitationWorkspaceGrant).values(
      invitationIds.map((invitationId, index) => ({
        id: generateId(),
        invitationId,
        workspaceId: invitedWorkspaceIds[index],
        permission: 'write' as const,
      }))
    )
  }, 120_000)

  afterAll(async () => {
    await db.delete(invitation).where(inArray(invitation.id, invitationIds))
    await db
      .delete(permissionGroup)
      .where(inArray(permissionGroup.organizationId, [bigOrganizationId]))
    await db.delete(workspace).where(inArray(workspace.id, memberWorkspaceIds))
    await db.delete(project).where(inArray(project.id, memberWorkspaceIds))
    await deleteWorkspaceFixture(db, inArray(workspace.id, fixtureWorkspaceIds))
    await db.delete(member).where(inArray(member.userId, userIds))
    await db
      .delete(organization)
      .where(
        inArray(organization.id, [bigOrganizationId, smallOrganizationId, foreignOrganizationId])
      )
    await db.delete(user).where(inArray(user.id, userIds))
  })

  it.each([
    ['an organization admin', bigAdminId],
    ['an organization owner', smallAdminId],
    ['a member with grants', memberId],
    ['an external grantee', externalId],
  ])('matches the row reader for %s in every scope', async (_label, userId) => {
    for (const scope of ['active', 'archived', 'all'] as const) {
      const rows = await listAccessibleWorkspaceRowsForUser(userId, scope)
      expect(await accessibleIds(userId, scope)).toEqual(
        new Set(rows.map((row) => row.workspace.id))
      )
    }
    const rows = await listAccessibleWorkspaceRowsForUser(userId, 'active')
    expect(await accessibleIds(userId, 'active', { organizationId: bigOrganizationId })).toEqual(
      new Set(
        rows
          .filter((row) => row.workspace.organizationId === bigOrganizationId)
          .map((row) => row.workspace.id)
      )
    )
    expect(await accessibleIds(userId, 'active', { adminOnly: true })).toEqual(
      new Set(rows.filter((row) => row.permissionType === 'admin').map((row) => row.workspace.id))
    )
  })

  it('gives the invitation token only where the caller administers the workspace', async () => {
    const pending = (
      await listInvitationsForWorkspaces(accessibleWorkspaceIdsQuery(memberId))
    ).filter((row) => invitationIds.includes(row.id))
    expect(new Set(pending.map((row) => row.workspaceId))).toEqual(
      new Set([teamWorkspaceId, retiredWorkspaceId])
    )
    /** A read grant, and an admin grant on a retired workspace, which is read-only for everyone. */
    expect(await listAdministeredWorkspaceIds(memberId, invitedWorkspaceIds)).toEqual(new Set())
    /** Through the organization role, not the read grant on another organization's workspace. */
    expect(await listAdministeredWorkspaceIds(bigAdminId, invitedWorkspaceIds)).toEqual(
      new Set([teamWorkspaceId])
    )
    expect(await listAdministeredWorkspaceIds(smallAdminId, invitedWorkspaceIds)).toEqual(
      new Set([smallWorkspaceIds[0]])
    )
    expect(await listAdministeredWorkspaceIds(externalId, invitedWorkspaceIds)).toEqual(
      new Set([foreignWorkspaceId])
    )
    /** One invitation per row, so a workspace with many is named many times. */
    const once = await cost(() => listAdministeredWorkspaceIds(bigAdminId, [teamWorkspaceId]))
    const repeated = await cost(() =>
      listAdministeredWorkspaceIds(bigAdminId, Array(50).fill(teamWorkspaceId))
    )
    expect(repeated).toEqual(once)
  })

  it('lists the v2 workspaces the permission groups allow', async () => {
    const { workspaces, hasMore } = await listPublicWorkspaces.execute({
      principal: createPersonalApiKeyPrincipal({ userId: bigAdminId }),
      input: { sortBy: 'name', sortOrder: 'asc', limit: 1000, offset: MEMBER_WORKSPACES - 1000 },
    })
    const rows = await listAccessibleWorkspaceRowsForUser(bigAdminId, 'active')
    const expected = rows.filter(({ workspace: row }) => row.allowPersonalApiKeys)
    expect(expected).toHaveLength(MEMBER_WORKSPACES + 3)
    const allowed = new Set(expected.map(({ workspace: row }) => row.id))
    expect(workspaces.every(({ id }) => allowed.has(id))).toBe(true)
    expect(workspaces).toHaveLength(1000)
    expect(hasMore).toBe(true)
  })

  it('withholds a governed workspace from its member, not from an organization admin', async () => {
    const listed = async (userId: string) => {
      const { workspaces } = await listPublicWorkspaces.execute({
        principal: createPersonalApiKeyPrincipal({ userId }),
        input: { sortBy: 'name', sortOrder: 'asc', limit: 10, offset: 0 },
      })
      return workspaces.map(({ id }) => id)
    }
    expect(await listed(memberUserIds[0])).toEqual([])
    expect(await listed(memberUserIds[1])).toEqual([memberWorkspaceIds[1]])
    expect(await listed(bigAdminId)).toContain(governedWorkspaceId)
  })

  it.each([
    ['the workflow list', (userId: string) => listWorkflowsForUser({ userId, scope: 'active' })],
    [
      'a workflow lookup by name',
      (userId: string) => resolveWorkflowIdForUser(userId, undefined, 'No such workflow'),
    ],
    [
      'the pending invitation list',
      async (userId: string) => {
        const rows = await listInvitationsForWorkspaces(accessibleWorkspaceIdsQuery(userId))
        return listAdministeredWorkspaceIds(
          userId,
          rows.map((row) => row.workspaceId)
        )
      },
    ],
  ])(
    'sends the same statements for %s however many workspaces an admin reaches',
    async (_label, read) => {
      const small = await cost(() => read(smallAdminId))
      const big = await cost(() => read(bigAdminId))
      expect(big.count).toBe(small.count)
      expect(big.maxBound).toBeLessThan(50)
    }
  )

  /**
   * It sorts and pages after the permission groups decide, so it still reads every candidate's id
   * once; what must not grow is a permission-group read per workspace.
   */
  it('resolves permission groups for the v2 workspace list in the same statements however many workspaces an admin reaches', async () => {
    const read = (userId: string) =>
      listPublicWorkspaces.execute({
        principal: createPersonalApiKeyPrincipal({ userId }),
        input: { sortBy: 'name', sortOrder: 'asc', limit: 10, offset: 0 },
      })
    const small = await cost(() => read(smallAdminId))
    const big = await cost(() => read(bigAdminId))
    expect(big.count).toBe(small.count)
  })

  describe('Chat organization workspace list', () => {
    const listWorkspaces = (userId: string, organizationId: string, page: Partial<SettingsPage>) =>
      settingsOperations['organization/access-control'].list_workspaces.execute(
        organizationChat(userId, organizationId),
        page
      )
    /** What the list returned when it read every workspace and paged in memory. */
    async function pageInMemory(userId: string, organizationId: string, page: SettingsPage) {
      const chat = organizationChat(userId, organizationId)
      const { data } = await listPermissionGroupWorkspaces.execute({
        principal: chat.principal,
        input: { organizationId },
      })
      return settingsPage(data.map(projectSettingsWorkspace), page, (row) => row.id)
    }

    it('returns the pages it returned when it paged in memory, archived workspaces included', async () => {
      let offset: number | null = 0
      while (offset !== null) {
        const page = { offset, limit: 100 }
        const result = (await listWorkspaces(bigAdminId, bigOrganizationId, page)) as {
          nextOffset: number | null
        }
        expect(result).toEqual(await pageInMemory(bigAdminId, bigOrganizationId, page))
        offset = result.nextOffset
      }
      for (const offset of [0, 1, 2, 50]) {
        const page = { offset, limit: 25 }
        expect(await listWorkspaces(smallAdminId, smallOrganizationId, page)).toEqual(
          await pageInMemory(smallAdminId, smallOrganizationId, page)
        )
      }
      expect(await listWorkspaces(bigAdminId, bigOrganizationId, {})).toEqual(
        await pageInMemory(bigAdminId, bigOrganizationId, { offset: 0, limit: 25 })
      )
    })

    it('reads the same statements and rows however many workspaces the organization has', async () => {
      const page = { offset: 0, limit: 2 }
      const small = () => listWorkspaces(smallAdminId, smallOrganizationId, page)
      const big = () => listWorkspaces(bigAdminId, bigOrganizationId, page)
      expect((await cost(big)).count).toBe((await cost(small)).count)
      expect(await rowsRead(big)).toBe(await rowsRead(small))
    })
  })
})
