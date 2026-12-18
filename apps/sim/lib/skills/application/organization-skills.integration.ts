import { db } from '@sim/db'
import { member, organization, permissions, skill, user, workspace } from '@sim/db/schema'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { createSessionPrincipal } from '@sim/testing/factories/principal.factory'
import { generateId } from '@sim/utils/id'
import { inArray } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { OrganizationMembershipNotFoundError } from '@/lib/core/application/organization-authorization'
import { listOrganizationSkillsUseCase } from '@/lib/skills/application/use-cases'

/**
 * The organization `/` menu lists skills across workspaces in one read, so that read alone decides
 * which workspaces' skills a person sees. These pin it to the workspaces the person can open in
 * this organization, as the per-workspace list would have, and to names only.
 */
const organizationId = generateId()
const otherOrganizationId = generateId()
const adminId = generateId()
const memberId = generateId()
const outsiderId = generateId()
const ownerId = generateId()
const userIds = [adminId, memberId, outsiderId, ownerId]

const granted = generateId()
const ungranted = generateId()
const archived = generateId()
const foreign = generateId()
const workspaceIds = [granted, ungranted, archived, foreign]

const skills = [
  { id: generateId(), workspaceId: granted, name: 'review' },
  { id: generateId(), workspaceId: granted, name: 'summarize' },
  { id: generateId(), workspaceId: ungranted, name: 'forecast' },
  { id: generateId(), workspaceId: archived, name: 'archived-skill' },
  { id: generateId(), workspaceId: foreign, name: 'foreign-skill' },
]

function listAs(userId: string) {
  return listOrganizationSkillsUseCase.execute({
    principal: createSessionPrincipal({ userId, sessionId: generateId() }),
    input: { organizationId },
  })
}

beforeAll(async () => {
  const now = new Date()
  await db.insert(user).values(
    userIds.map((id) => ({
      id,
      name: 'Organization skills fixture',
      email: `${id}@organization-skills.test`,
      emailVerified: true,
      createdAt: now,
      updatedAt: now,
    }))
  )
  await db.insert(organization).values([
    { id: organizationId, name: 'Skills org', slug: `skills-${organizationId}`, createdAt: now },
    {
      id: otherOrganizationId,
      name: 'Other org',
      slug: `skills-${otherOrganizationId}`,
      createdAt: now,
    },
  ])
  await db.insert(member).values([
    { id: generateId(), userId: adminId, organizationId, role: 'admin', createdAt: now },
    { id: generateId(), userId: memberId, organizationId, role: 'member', createdAt: now },
    { id: generateId(), userId: ownerId, organizationId, role: 'owner', createdAt: now },
  ])
  await insertWorkspaceFixture(db, [
    { id: granted, name: 'Granted', ownerId, billedAccountUserId: ownerId, organizationId },
    { id: ungranted, name: 'Ungranted', ownerId, billedAccountUserId: ownerId, organizationId },
    {
      id: archived,
      name: 'Archived',
      ownerId,
      billedAccountUserId: ownerId,
      organizationId,
      archivedAt: now,
    },
    {
      id: foreign,
      name: 'Foreign',
      ownerId,
      billedAccountUserId: ownerId,
      organizationId: otherOrganizationId,
    },
  ])
  await db.insert(permissions).values(
    [granted, archived, foreign].map((entityId) => ({
      id: generateId(),
      userId: memberId,
      entityType: 'workspace',
      entityId,
      permissionType: 'read' as const,
    }))
  )
  await db.insert(skill).values(
    skills.map((row) => ({
      ...row,
      userId: ownerId,
      description: `${row.name} description`,
      content: `${row.name} body`.repeat(1_000),
      createdAt: now,
      updatedAt: now,
    }))
  )
}, 30_000)

afterAll(async () => {
  await db.delete(skill).where(
    inArray(
      skill.id,
      skills.map((row) => row.id)
    )
  )
  await db.delete(permissions).where(inArray(permissions.userId, userIds))
  await db.delete(member).where(inArray(member.userId, userIds))
  await deleteWorkspaceFixture(db, inArray(workspace.id, workspaceIds))
  await db
    .delete(organization)
    .where(inArray(organization.id, [organizationId, otherOrganizationId]))
  await db.delete(user).where(inArray(user.id, userIds))
})

describe('listOrganizationSkillsUseCase', () => {
  it('gives a member the skills of the organization workspaces they can open, names only', async () => {
    const result = await listAs(memberId)

    expect(result).toEqual([
      { id: skills[0].id, name: 'review', workspaceId: granted, workspaceName: 'Granted' },
      { id: skills[1].id, name: 'summarize', workspaceId: granted, workspaceName: 'Granted' },
    ])
  })

  it('gives an organization admin every active workspace, and never another organization', async () => {
    const result = await listAs(adminId)

    expect(result.map(({ name, workspaceId }) => ({ name, workspaceId }))).toEqual([
      { name: 'forecast', workspaceId: ungranted },
      { name: 'review', workspaceId: granted },
      { name: 'summarize', workspaceId: granted },
    ])
  })

  it('refuses someone outside the organization', async () => {
    await expect(listAs(outsiderId)).rejects.toBeInstanceOf(OrganizationMembershipNotFoundError)
  })
})
