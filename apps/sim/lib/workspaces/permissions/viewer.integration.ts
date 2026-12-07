import type { PersonalApiKeyPrincipal, SessionPrincipal } from '@sim/auth/principal'
import { db } from '@sim/db'
import {
  credential,
  member,
  organization,
  permissionGroup,
  permissions,
  skill,
  user,
  workspace,
} from '@sim/db/schema'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { generateId } from '@sim/utils/id'
import { eq, inArray } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { listCredentialMembersUseCase } from '@/lib/credentials/application/members'
import { listSkillEditorsUseCase } from '@/lib/skills/application/use-cases'
import { listPublicWorkspaceMembers } from '@/lib/workspaces/application/list-public-workspace-members'
import { readWorkspacePermissions } from '@/lib/workspaces/application/manage-permissions'

/** Every workspace roster a read-only collaborator can reach, against `hideOrgMemberDirectory`. */
describe('Workspace rosters under a withheld member directory in PostgreSQL', () => {
  const organizationId = generateId()
  const workspaceId = generateId()
  const credentialId = generateId()
  const skillId = generateId()
  /** Organization admins with no grant in the workspace, sorting before everyone who has one. */
  const inheritedAdminIds = [generateId(), generateId()]
  const grantedOrgAdminId = generateId()
  const workspaceAdminId = generateId()
  const readerId = generateId()
  const grantedIds = [grantedOrgAdminId, workspaceAdminId, readerId]
  const userIds = [...inheritedAdminIds, ...grantedIds]

  const session = (userId: string): SessionPrincipal => ({
    kind: 'session',
    userId,
    sessionId: generateId(),
  })
  const personalKey = (userId: string): PersonalApiKeyPrincipal => ({
    kind: 'personal_api_key',
    userId,
    keyId: generateId(),
    access: 'read',
  })
  const workspaceKey = {
    kind: 'workspace_api_key' as const,
    workspaceId,
    keyId: generateId(),
    access: 'read' as const,
  }

  const idsOf = (rows: Array<{ userId: string }>) => rows.map(({ userId }) => userId).sort()
  const sorted = (ids: string[]) => [...ids].sort()
  const emailOrder = { sortBy: 'email', sortOrder: 'asc' } as const

  /** Each roster read, and whether it lists only admins of the workspace. */
  const rosters = [
    {
      name: 'workspace permissions',
      adminsOnly: false,
      read: async (userId: string) =>
        (
          await readWorkspacePermissions.execute({
            principal: session(userId),
            input: { workspaceId },
          })
        ).users,
    },
    {
      name: 'public workspace members',
      adminsOnly: false,
      read: async (userId: string) =>
        (
          await listPublicWorkspaceMembers.execute({
            principal: personalKey(userId),
            input: { workspaceId, limit: 50 },
          })
        ).page.members,
    },
    {
      name: 'credential members',
      adminsOnly: true,
      read: async (userId: string) =>
        (
          await listCredentialMembersUseCase.execute({
            principal: session(userId),
            input: { credentialId },
          })
        ).members,
    },
    {
      name: 'paged credential members',
      adminsOnly: true,
      read: async (userId: string) =>
        (
          await listCredentialMembersUseCase.execute({
            principal: personalKey(userId),
            input: { credentialId, limit: 50, ...emailOrder },
          })
        ).members,
    },
    {
      name: 'skill editors',
      adminsOnly: true,
      read: async (userId: string) =>
        (
          await listSkillEditorsUseCase.execute({
            principal: session(userId),
            input: { skillId, ...emailOrder },
          })
        ).editors,
    },
  ]

  async function setDirectoryHidden(hideOrgMemberDirectory: boolean) {
    await db
      .update(permissionGroup)
      .set({ config: { hideOrgMemberDirectory } })
      .where(eq(permissionGroup.organizationId, organizationId))
  }

  beforeAll(async () => {
    const now = new Date()
    await db.insert(user).values(
      userIds.map((id, index) => ({
        id,
        name: `Roster ${index}`,
        email: `${index}-${id}@roster.test`,
        emailVerified: true,
        createdAt: now,
        updatedAt: now,
      }))
    )
    await db
      .insert(organization)
      .values({ id: organizationId, name: 'Roster test', slug: organizationId, createdAt: now })
    await db.insert(member).values(
      userIds.map((userId) => ({
        id: generateId(),
        userId,
        organizationId,
        role: userId === workspaceAdminId || userId === readerId ? 'member' : 'admin',
        createdAt: now,
      }))
    )
    await insertWorkspaceFixture(db, {
      id: workspaceId,
      name: 'Roster test',
      ownerId: workspaceAdminId,
      billedAccountUserId: workspaceAdminId,
      organizationId,
      workspaceMode: 'organization',
    })
    await db.insert(permissions).values(
      grantedIds.map((userId) => ({
        id: generateId(),
        userId,
        entityType: 'workspace',
        entityId: workspaceId,
        permissionType: userId === workspaceAdminId ? ('admin' as const) : ('read' as const),
      }))
    )
    await db.insert(permissionGroup).values({
      id: generateId(),
      organizationId,
      name: 'Everyone',
      createdBy: workspaceAdminId,
      isDefault: true,
      config: {},
    })
    await db.insert(credential).values({
      id: credentialId,
      workspaceId,
      type: 'service_account',
      displayName: 'Roster test',
      providerId: 'google-service-account',
      createdBy: workspaceAdminId,
    })
    await db.insert(skill).values({
      id: skillId,
      workspaceId,
      userId: workspaceAdminId,
      name: 'roster-test',
      description: 'Roster test',
      content: 'Roster test',
    })
  })

  beforeEach(() => setDirectoryHidden(true))

  afterAll(async () => {
    await deleteWorkspaceFixture(db, eq(workspace.id, workspaceId))
    await db.delete(organization).where(eq(organization.id, organizationId))
    await db.delete(user).where(inArray(user.id, userIds))
  })

  describe.each(rosters)('$name', ({ adminsOnly, read }) => {
    const granted = adminsOnly ? [grantedOrgAdminId, workspaceAdminId] : grantedIds
    const everyone = [...inheritedAdminIds, ...granted]

    it('withholds admins without a workspace grant from members and workspace admins', async () => {
      expect(idsOf(await read(readerId))).toEqual(sorted(granted))
      expect(idsOf(await read(workspaceAdminId))).toEqual(sorted(granted))
    })

    it('keeps the whole roster for organization admins', async () => {
      expect(idsOf(await read(inheritedAdminIds[0]))).toEqual(sorted(everyone))
    })

    it('keeps the whole roster while the directory is available', async () => {
      await setDirectoryHidden(false)
      expect(idsOf(await read(readerId))).toEqual(sorted(everyone))
    })
  })

  it('withholds admins without a workspace grant from workspace API keys', async () => {
    const { page } = await listPublicWorkspaceMembers.execute({
      principal: workspaceKey,
      input: { workspaceId, limit: 50 },
    })
    expect(idsOf(page.members)).toEqual(sorted(grantedIds))

    const { editors } = await listSkillEditorsUseCase.execute({
      principal: workspaceKey,
      input: { workspaceId, skillId, ...emailOrder },
    })
    expect(idsOf(editors)).toEqual(sorted([grantedOrgAdminId, workspaceAdminId]))
  })

  it('pages the visible members with their effective roles', async () => {
    const seen: Array<{ userId: string; role: string }> = []
    let afterEmail: string | undefined
    do {
      const { page } = await listPublicWorkspaceMembers.execute({
        principal: personalKey(readerId),
        input: { workspaceId, limit: 1, afterEmail },
      })
      seen.push(...page.members.map(({ userId, role }) => ({ userId, role })))
      afterEmail = page.nextEmail ?? undefined
    } while (afterEmail && seen.length < userIds.length)

    expect(seen).toEqual([
      { userId: grantedOrgAdminId, role: 'admin' },
      { userId: workspaceAdminId, role: 'admin' },
      { userId: readerId, role: 'read' },
    ])
  })
})
