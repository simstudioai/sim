/**
 * The Access tab of organization connected accounts against real PostgreSQL, real organization
 * authorization, and the real resource policy, for an organization with more workspaces than one
 * policy may grant.
 *
 * Failure modes: the Access read refusing (or loading every workspace) once the organization has
 * more workspaces than the grant cap; the read naming workspaces that have no access; the search
 * offering a workspace that already has access, an archived one, or another organization's; a
 * `%` or `_` in the search matching every name; the search returning an unbounded list; a
 * workspace found by search failing to save; a member who is not an admin reading the search; a
 * granted workspace later archived or moved to another organization still reading as granted,
 * which breaks the tab and blocks every save of the remaining grants.
 */
import { db } from '@sim/db'
import {
  credentialGroup,
  member,
  organization,
  resourcePolicy,
  user,
  workspace,
} from '@sim/db/schema'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { createSessionPrincipal } from '@sim/testing/factories/principal.factory'
import { generateId } from '@sim/utils/id'
import { eq, inArray } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest'
import {
  getOrganizationAccountWorkspaceAccess,
  searchOrganizationAccountWorkspaces,
  updateOrganizationAccountWorkspaceAccess,
} from '@/lib/credential-groups/application/organization-access'
import { buildOrganizationAccountAccessPolicy } from '@/lib/credential-groups/application/workspace-access-policy'
import {
  ORGANIZATION_ACCOUNT_WORKSPACE_LIMIT,
  ORGANIZATION_ACCOUNT_WORKSPACE_SEARCH_LIMIT,
} from '@/lib/credential-groups/limits'

vi.mock('@/lib/credential-groups/scoped-availability', () => ({
  isScopedCredentialGroupsAvailable: async () => true,
}))

const organizationId = generateId()
const otherOrganizationId = generateId()
const groupId = generateId()
const adminId = generateId()
const memberId = generateId()
const domain = `${generateId().slice(0, 12).toLowerCase()}.test`

/** One more than a policy may grant, so the organization outgrows the grant cap. */
const bulkWorkspaceIds = Array.from({ length: ORGANIZATION_ACCOUNT_WORKSPACE_LIMIT + 1 }, () =>
  generateId()
)
const grantedId = bulkWorkspaceIds[0]
const payrollId = generateId()
const archivedPayrollId = generateId()
const otherPayrollId = generateId()
const retiringId = generateId()
const movingId = generateId()

const admin = () => createSessionPrincipal({ userId: adminId, sessionId: generateId() })
const search = (term: string, principal = admin()) =>
  searchOrganizationAccountWorkspaces.execute({
    principal,
    input: { organizationId, search: term },
  })
const read = () =>
  getOrganizationAccountWorkspaceAccess.execute({ principal: admin(), input: { organizationId } })

beforeAll(async () => {
  const now = new Date()
  await db.insert(organization).values(
    [organizationId, otherOrganizationId].map((id) => ({
      id,
      name: 'Workspace access fixture',
      slug: id,
      createdAt: now,
    }))
  )
  await db.insert(user).values(
    [adminId, memberId].map((id) => ({
      id,
      name: id === adminId ? 'Admin' : 'Member',
      email: `${id}@${domain}`,
      emailVerified: true,
      createdAt: now,
      updatedAt: now,
    }))
  )
  await db.insert(member).values([
    { id: generateId(), organizationId, userId: adminId, role: 'owner', createdAt: now },
    { id: generateId(), organizationId, userId: memberId, role: 'member', createdAt: now },
  ])
  const row = (id: string, name: string, owner: string) => ({
    id,
    name,
    ownerId: adminId,
    billedAccountUserId: adminId,
    organizationId: owner,
  })
  await insertWorkspaceFixture(db, [
    ...bulkWorkspaceIds.map((id, index) =>
      row(id, `Team ${String(index).padStart(4, '0')}`, organizationId)
    ),
    row(payrollId, 'Payroll 100%', organizationId),
    { ...row(archivedPayrollId, 'Payroll archive', organizationId), archivedAt: now },
    row(otherPayrollId, 'Payroll elsewhere', otherOrganizationId),
    row(retiringId, 'Zeta retiring', organizationId),
    row(movingId, 'Zeta moving', organizationId),
  ])
  await db.insert(credentialGroup).values({
    id: groupId,
    organizationId,
    publicId: generateId(),
    name: 'Connected accounts',
    options: [],
  })
  await db.insert(resourcePolicy).values({
    id: generateId(),
    organizationId,
    resourceType: 'credential_group',
    resourceId: groupId,
    document: buildOrganizationAccountAccessPolicy(groupId, [
      { workspaceId: grantedId, access: { mode: 'all' } },
    ]),
  })
}, 120_000)

afterAll(async () => {
  const organizations = [organizationId, otherOrganizationId]
  await deleteWorkspaceFixture(db, inArray(workspace.organizationId, organizations))
  await db.delete(organization).where(inArray(organization.id, organizations))
  await db.delete(user).where(inArray(user.id, [adminId, memberId]))
})

describe('Access tab for an organization with more workspaces than the grant cap', () => {
  it('reads the grants with only the granted workspaces named', async () => {
    const access = await read()
    expect(access.grants).toEqual([{ workspaceId: grantedId, access: { mode: 'all' } }])
    expect(access.workspaces).toEqual([{ id: grantedId, name: 'Team 0000' }])
  })

  it('finds a workspace without access by name, leaving out granted, archived, and foreign ones', async () => {
    const payroll = await search('payroll')
    expect(payroll.workspaces).toEqual([{ id: payrollId, name: 'Payroll 100%' }])
    const team = await search('Team 000')
    expect(team.workspaces.map((entry) => entry.id)).not.toContain(grantedId)
    expect(team.workspaces.map((entry) => entry.name)).toEqual(
      Array.from({ length: 9 }, (_, index) => `Team 000${index + 1}`)
    )
  })

  it('treats % and _ in the search as literal characters', async () => {
    expect((await search('100%')).workspaces).toEqual([{ id: payrollId, name: 'Payroll 100%' }])
    expect((await search('%')).workspaces).toEqual([{ id: payrollId, name: 'Payroll 100%' }])
    expect((await search('_')).workspaces).toEqual([])
  })

  it('returns at most one page of matches for an empty search', async () => {
    const { workspaces } = await search('')
    expect(workspaces).toHaveLength(ORGANIZATION_ACCOUNT_WORKSPACE_SEARCH_LIMIT)
    expect(workspaces.map((entry) => entry.id)).not.toContain(grantedId)
  })

  it('refuses the search to a member who is not an admin', async () => {
    await expect(
      search('payroll', createSessionPrincipal({ userId: memberId, sessionId: generateId() }))
    ).rejects.toMatchObject({ code: 'forbidden' })
  })

  it('saves a workspace found by search, which then reads as granted and leaves the search', async () => {
    const before = await read()
    const [found] = (await search('payroll')).workspaces
    if (!found) throw new Error('Payroll workspace was not found')
    await updateOrganizationAccountWorkspaceAccess.execute({
      principal: admin(),
      input: {
        organizationId,
        revision: before.revision,
        grants: [...before.grants, { workspaceId: found.id, access: { mode: 'all' } }],
      },
    })
    const after = await read()
    expect(after.revision).toBe(before.revision + 1)
    expect(after.workspaces).toEqual([
      { id: payrollId, name: 'Payroll 100%' },
      { id: grantedId, name: 'Team 0000' },
    ])
    expect((await search('payroll')).workspaces).toEqual([])
    const [policy] = await db
      .select({ revision: resourcePolicy.revision })
      .from(resourcePolicy)
      .where(eq(resourcePolicy.resourceId, groupId))
    expect(policy?.revision).toBe(after.revision)
  })

  it('leaves out a granted workspace once it is archived or moved, and saves the remaining grants', async () => {
    const before = await read()
    const added = [retiringId, movingId].map((workspaceId) => ({
      workspaceId,
      access: { mode: 'all' as const },
    }))
    await updateOrganizationAccountWorkspaceAccess.execute({
      principal: admin(),
      input: { organizationId, revision: before.revision, grants: [...before.grants, ...added] },
    })
    await db.update(workspace).set({ archivedAt: new Date() }).where(eq(workspace.id, retiringId))
    const projectOf = async (workspaceId: string) => {
      const [row] = await db
        .select({ projectId: workspace.projectId })
        .from(workspace)
        .where(eq(workspace.id, workspaceId))
      if (!row) throw new Error('Workspace fixture was not found')
      return row.projectId
    }
    const originalProjectId = await projectOf(movingId)
    await db
      .update(workspace)
      .set({ organizationId: otherOrganizationId, projectId: await projectOf(otherPayrollId) })
      .where(eq(workspace.id, movingId))
    onTestFinished(async () => {
      await db
        .update(workspace)
        .set({ organizationId, projectId: originalProjectId })
        .where(eq(workspace.id, movingId))
    })

    const stale = await read()
    expect(stale.grants).toEqual(before.grants)
    expect(stale.workspaces).toEqual(before.workspaces)

    await updateOrganizationAccountWorkspaceAccess.execute({
      principal: admin(),
      input: { organizationId, revision: stale.revision, grants: stale.grants },
    })
    const after = await read()
    expect(after.revision).toBe(stale.revision + 1)
    expect(after.grants).toEqual(before.grants)
    await expect(
      updateOrganizationAccountWorkspaceAccess.execute({
        principal: admin(),
        input: {
          organizationId,
          revision: after.revision,
          grants: [...after.grants, { workspaceId: retiringId, access: { mode: 'all' } }],
        },
      })
    ).rejects.toMatchObject({ code: 'validation' })
  })
})
