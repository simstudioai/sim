/**
 * The workspace list's invite plan lookups against real PostgreSQL: a fixed number of statements
 * however many billed users and organizations the viewer's workspaces span, and each one's plan
 * category the same as the single lookup gives; and which workspace is the viewer's own personal one.
 */
import { authMock } from '@sim/testing/mocks/auth.mock'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/auth', () => authMock)

import { db } from '@sim/db'
import { member, organization, permissions, subscription, user, workspace } from '@sim/db/schema'
import { captureStatements } from '@sim/db/testing/statements'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { generateId } from '@sim/utils/id'
import { inArray } from 'drizzle-orm'
import { listWorkspacesForViewer } from '@/lib/workspaces/list'
import {
  getInvitePlanCategories,
  getInvitePlanCategoryForOrganization,
  getInvitePlanCategoryForUser,
} from '@/lib/workspaces/policy'

const userIds: string[] = []
const organizationIds: string[] = []
const workspaceIds: string[] = []

async function seedUsers(count: number) {
  const now = new Date()
  const ids = Array.from({ length: count }, () => generateId())
  userIds.push(...ids)
  await db.insert(user).values(
    ids.map((id) => ({
      id,
      name: 'Workspace list fixture',
      email: `${id}@workspace-list.test`,
      emailVerified: true,
      createdAt: now,
      updatedAt: now,
    }))
  )
  return ids
}

async function seedOrganizations(count: number) {
  const ids = Array.from({ length: count }, () => generateId())
  organizationIds.push(...ids)
  await db
    .insert(organization)
    .values(ids.map((id) => ({ id, name: 'Workspace list fixture', slug: id })))
  return ids
}

/** A viewer with write access to `count` personal workspaces and `count` organization ones. */
async function seedViewer(count: number) {
  const [viewerId] = await seedUsers(1)
  const billedUserIds = await seedUsers(count)
  const orgIds = await seedOrganizations(count)
  const rows = billedUserIds.flatMap((billedUserId, index) => [
    {
      id: generateId(),
      name: 'Personal fixture',
      ownerId: billedUserId,
      billedAccountUserId: billedUserId,
    },
    {
      id: generateId(),
      name: 'Organization fixture',
      ownerId: billedUserId,
      billedAccountUserId: billedUserId,
      workspaceMode: 'organization' as const,
      organizationId: orgIds[index],
    },
  ])
  workspaceIds.push(...rows.map((row) => row.id))
  await insertWorkspaceFixture(db, rows)
  await db.insert(permissions).values(
    rows.map((row) => ({
      id: generateId(),
      userId: viewerId,
      entityType: 'workspace' as const,
      entityId: row.id,
      permissionType: 'write' as const,
    }))
  )
  return viewerId
}

describe('workspace list invite plans in PostgreSQL', () => {
  beforeAll(() => {
    vi.stubGlobal('fetch', async () => new Response(null, { status: 200 }))
  })

  afterAll(async () => {
    vi.unstubAllGlobals()
    await deleteWorkspaceFixture(db, inArray(workspace.id, workspaceIds))
    await db
      .delete(subscription)
      .where(inArray(subscription.referenceId, [...userIds, ...organizationIds]))
    await db.delete(organization).where(inArray(organization.id, organizationIds))
    await db.delete(user).where(inArray(user.id, userIds))
  })

  it('lists 40 workspaces with the same statements as 4', async () => {
    async function listStatementCount(count: number) {
      const viewerId = await seedViewer(count)
      let listed = 0
      const statements = await captureStatements(db, async () => {
        const payload = await listWorkspacesForViewer({
          userId: viewerId,
          activeOrganizationId: null,
        })
        listed = payload.workspaces.length
      })
      expect(listed).toBe(count * 2)
      return statements.length
    }

    expect(await listStatementCount(20)).toBe(await listStatementCount(2))
  })

  it('gives every billed user and organization the category its single lookup gives', async () => {
    const [pro, trialing, orgMemberWithPro, free] = await seedUsers(4)
    const [teamOrg, pastDueOrg, upgradedOrg] = await seedOrganizations(3)
    await db.insert(member).values({
      id: generateId(),
      userId: orgMemberWithPro,
      organizationId: teamOrg,
      role: 'member',
    })
    const sub = (referenceId: string, plan: string, status: string, periodStart: string) => ({
      id: generateId(),
      referenceId,
      plan,
      status,
      periodStart: new Date(periodStart),
    })
    await db
      .insert(subscription)
      .values([
        sub(pro, 'pro', 'active', '2026-11-01'),
        sub(trialing, 'pro', 'trialing', '2026-11-01'),
        sub(orgMemberWithPro, 'pro', 'active', '2026-11-01'),
        sub(teamOrg, 'team', 'active', '2026-11-01'),
        sub(pastDueOrg, 'team', 'past_due', '2026-11-01'),
        sub(upgradedOrg, 'team', 'active', '2026-10-01'),
        sub(upgradedOrg, 'pro', 'active', '2026-11-01'),
      ])
    const billedUserIds = [pro, trialing, orgMemberWithPro, free]
    const orgIds = [teamOrg, pastDueOrg, upgradedOrg]

    const { byBilledUser, byOrganization } = await getInvitePlanCategories({
      billedUserIds,
      organizationIds: orgIds,
    })

    expect([...byBilledUser]).toEqual([
      [pro, 'pro'],
      [trialing, 'free'],
      [orgMemberWithPro, 'team'],
      [free, 'free'],
    ])
    expect([...byOrganization]).toEqual([
      [teamOrg, 'team'],
      [pastDueOrg, 'free'],
      [upgradedOrg, 'pro'],
    ])
    for (const id of billedUserIds) {
      expect(byBilledUser.get(id)).toBe(await getInvitePlanCategoryForUser(id))
    }
    for (const id of orgIds) {
      expect(byOrganization.get(id)).toBe(await getInvitePlanCategoryForOrganization(id))
    }
  })

  it("marks only the viewer's own personal workspace, not another one they own or share", async () => {
    const [alex, sam] = await seedUsers(2)
    const [org, formerOrg] = await seedOrganizations(2)
    const inOrg = { workspaceMode: 'organization' as const, organizationId: org }
    const alexPersonal = {
      id: generateId(),
      name: 'Same name',
      ownerId: alex,
      billedAccountUserId: alex,
      memberUserId: alex,
      ...inOrg,
    }
    const alexOlder = {
      id: generateId(),
      name: 'Same name',
      ownerId: alex,
      billedAccountUserId: alex,
      ...inOrg,
    }
    const samPersonal = {
      id: generateId(),
      name: 'Sam',
      ownerId: sam,
      billedAccountUserId: sam,
      memberUserId: sam,
      ...inOrg,
    }
    const alexRetired = {
      id: generateId(),
      name: 'Retired',
      ownerId: alex,
      billedAccountUserId: alex,
      memberUserId: alex,
      workspaceMode: 'organization' as const,
      organizationId: formerOrg,
      retiredAt: new Date(),
    }
    const rows = [alexPersonal, alexOlder, alexRetired, samPersonal]
    workspaceIds.push(...rows.map((row) => row.id))
    await insertWorkspaceFixture(db, rows)
    const grant = (userId: string, entityId: string) => ({
      id: generateId(),
      userId,
      entityType: 'workspace' as const,
      entityId,
      permissionType: 'admin' as const,
    })
    await db
      .insert(permissions)
      .values([
        grant(alex, alexPersonal.id),
        grant(alex, alexOlder.id),
        grant(alex, alexRetired.id),
        grant(sam, samPersonal.id),
        grant(sam, alexPersonal.id),
      ])

    const marked = async (userId: string) =>
      Object.fromEntries(
        (await listWorkspacesForViewer({ userId, activeOrganizationId: null })).workspaces.map(
          (row) => [row.id, row.isViewerMemberWorkspace]
        )
      )

    expect(await marked(alex)).toEqual({
      [alexPersonal.id]: true,
      [alexOlder.id]: false,
      [alexRetired.id]: false,
    })
    expect(await marked(sam)).toEqual({
      [samPersonal.id]: true,
      [alexPersonal.id]: false,
    })
  })
})
