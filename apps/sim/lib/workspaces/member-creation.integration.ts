/**
 * Members creating organization workspaces under the default permission group's
 * `allowMemberWorkspaceCreation` grant, against PostgreSQL: the policy the
 * workspace list and create routes read, and the locked insert behind them.
 */

import { db } from '@sim/db'
import {
  member,
  organization,
  permissionGroup,
  project,
  subscription,
  user,
  workspace,
} from '@sim/db/schema'
import { generateId } from '@sim/utils/id'
import { eq, inArray } from 'drizzle-orm'
import { afterAll, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/core/config/env-flags', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/core/config/env-flags')>()),
  isHosted: true,
  isBillingEnabled: true,
}))

import { createWorkspace } from '@/lib/workspaces/create'
import {
  getWorkspaceCreationPolicy,
  WORKSPACE_MODE,
  WorkspaceCreationCapabilityWithheldError,
  WorkspaceCreationContextChangedError,
  type WorkspaceCreationPolicy,
} from '@/lib/workspaces/policy'

const userIds: string[] = []
const organizationIds: string[] = []

async function createUser() {
  const id = generateId()
  userIds.push(id)
  await db.insert(user).values({
    id,
    name: 'Member creation fixture',
    email: `${id}@member-creation.test`,
    emailVerified: true,
    createdAt: new Date(),
    updatedAt: new Date(),
  })
  return id
}

interface OrganizationFixture {
  id: string
  ownerId: string
  memberId: string
}

/** An organization with an owner, one plain member, and the given plan. */
async function createOrganization(
  plan: { name: 'enterprise' | 'team'; status: 'active' | 'past_due' } = {
    name: 'enterprise',
    status: 'active',
  }
): Promise<OrganizationFixture> {
  const [ownerId, memberId] = [await createUser(), await createUser()]
  const id = generateId()
  organizationIds.push(id)
  await db.insert(organization).values({ id, name: `Org ${id}`, slug: id, createdAt: new Date() })
  await db.insert(member).values([
    { id: generateId(), organizationId: id, userId: ownerId, role: 'owner' },
    { id: generateId(), organizationId: id, userId: memberId, role: 'member' },
  ])
  await db.insert(subscription).values({
    id: generateId(),
    plan: plan.name,
    referenceId: id,
    status: plan.status,
    seats: 10,
    metadata:
      plan.name === 'enterprise'
        ? { plan: 'enterprise', referenceId: id, seats: 10, monthlyPrice: 100 }
        : null,
  })
  return { id, ownerId, memberId }
}

async function addGroup(
  org: OrganizationFixture,
  group: { isDefault: boolean; config: Record<string, unknown> }
) {
  const id = generateId()
  await db.insert(permissionGroup).values({
    id,
    organizationId: org.id,
    name: `Group ${id}`,
    createdBy: org.ownerId,
    isDefault: group.isDefault,
    config: group.config,
  })
  return id
}

/** Creates exactly what the policy decided, as the workspace routes do. */
function createFromPolicy(userId: string, policy: WorkspaceCreationPolicy) {
  return createWorkspace({
    userId,
    name: 'Member workspace',
    skipDefaultWorkflow: true,
    organizationId: policy.organizationId,
    workspaceMode: policy.workspaceMode,
    billedAccountUserId: policy.billedAccountUserId,
    observedOrganizationId: policy.observedOrganizationId,
    governingPermissionGroupOrganizationId: policy.governingPermissionGroupOrganizationId,
  })
}

/** The organization-mode policy an admin would get, replayed by a member. */
async function forgedOrganizationPolicy(org: OrganizationFixture) {
  return {
    ...(await getWorkspaceCreationPolicy({ userId: org.ownerId })),
    observedOrganizationId: org.id,
  }
}

afterAll(async () => {
  if (userIds.length) {
    const created = await db
      .select({ id: workspace.id, projectId: workspace.projectId })
      .from(workspace)
      .where(inArray(workspace.ownerId, userIds))
    if (created.length) {
      await db.delete(workspace).where(
        inArray(
          workspace.id,
          created.map((row) => row.id)
        )
      )
      await db.delete(project).where(
        inArray(
          project.id,
          created.map((row) => row.projectId)
        )
      )
    }
  }
  if (organizationIds.length) {
    await db.delete(subscription).where(inArray(subscription.referenceId, organizationIds))
    await db.delete(organization).where(inArray(organization.id, organizationIds))
  }
  if (userIds.length) await db.delete(user).where(inArray(user.id, userIds))
})

describe('member workspace creation against PostgreSQL', () => {
  it('keeps members out while the default group does not grant it', async () => {
    const org = await createOrganization()
    await addGroup(org, { isDefault: true, config: {} })

    const policy = await getWorkspaceCreationPolicy({ userId: org.memberId })
    expect(policy).toMatchObject({
      canCreate: false,
      workspaceMode: WORKSPACE_MODE.ORGANIZATION,
      organizationId: org.id,
      status: 403,
    })

    await expect(
      createFromPolicy(org.memberId, await forgedOrganizationPolicy(org))
    ).rejects.toBeInstanceOf(WorkspaceCreationContextChangedError)
  })

  it('lets a member create an organization workspace billed to the owner when granted', async () => {
    const org = await createOrganization()
    await addGroup(org, { isDefault: true, config: { allowMemberWorkspaceCreation: true } })

    const policy = await getWorkspaceCreationPolicy({ userId: org.memberId })
    expect(policy).toMatchObject({
      canCreate: true,
      workspaceMode: WORKSPACE_MODE.ORGANIZATION,
      organizationId: org.id,
      billedAccountUserId: org.ownerId,
      governingPermissionGroupOrganizationId: org.id,
    })

    const created = await createFromPolicy(org.memberId, policy)
    const [row] = await db
      .select({
        organizationId: workspace.organizationId,
        workspaceMode: workspace.workspaceMode,
        ownerId: workspace.ownerId,
        billedAccountUserId: workspace.billedAccountUserId,
      })
      .from(workspace)
      .where(eq(workspace.id, created.id))
    expect(row).toEqual({
      organizationId: org.id,
      workspaceMode: WORKSPACE_MODE.ORGANIZATION,
      ownerId: org.memberId,
      billedAccountUserId: org.ownerId,
    })
  })

  it('ignores the grant on a group that is not the default', async () => {
    const org = await createOrganization()
    await addGroup(org, { isDefault: true, config: {} })
    await addGroup(org, { isDefault: false, config: { allowMemberWorkspaceCreation: true } })

    const policy = await getWorkspaceCreationPolicy({ userId: org.memberId })
    expect(policy.canCreate).toBe(false)
    await expect(
      createFromPolicy(org.memberId, await forgedOrganizationPolicy(org))
    ).rejects.toBeInstanceOf(WorkspaceCreationContextChangedError)
  })

  it('lets the workspace creation restriction override the grant', async () => {
    const org = await createOrganization()
    await addGroup(org, {
      isDefault: true,
      config: { allowMemberWorkspaceCreation: true, disableWorkspaceCreation: true },
    })

    const policy = await getWorkspaceCreationPolicy({ userId: org.memberId })
    expect(policy).toMatchObject({ canCreate: false, blockedReasonCode: 'permission-group-denied' })
  })

  it('refuses the insert when an admin withdraws the grant after the policy was read', async () => {
    const org = await createOrganization()
    const groupId = await addGroup(org, {
      isDefault: true,
      config: { allowMemberWorkspaceCreation: true },
    })

    const policy = await getWorkspaceCreationPolicy({ userId: org.memberId })
    expect(policy.canCreate).toBe(true)

    await db
      .update(permissionGroup)
      .set({ config: { allowMemberWorkspaceCreation: false } })
      .where(eq(permissionGroup.id, groupId))

    const error = await createFromPolicy(org.memberId, policy).catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(WorkspaceCreationContextChangedError)
    expect(error).not.toBeInstanceOf(WorkspaceCreationCapabilityWithheldError)
  })

  it('refuses the insert when the organization dropped to Team after the policy was read', async () => {
    const org = await createOrganization()
    await addGroup(org, { isDefault: true, config: { allowMemberWorkspaceCreation: true } })

    const policy = await getWorkspaceCreationPolicy({ userId: org.memberId })
    expect(policy.canCreate).toBe(true)

    await db
      .update(subscription)
      .set({ plan: 'team', metadata: null })
      .where(eq(subscription.referenceId, org.id))

    await expect(createFromPolicy(org.memberId, policy)).rejects.toBeInstanceOf(
      WorkspaceCreationContextChangedError
    )
  })

  it('ignores the grant for an organization without Enterprise governance', async () => {
    const org = await createOrganization({ name: 'team', status: 'active' })
    await addGroup(org, { isDefault: true, config: { allowMemberWorkspaceCreation: true } })

    const policy = await getWorkspaceCreationPolicy({ userId: org.memberId })
    expect(policy).toMatchObject({ canCreate: false, workspaceMode: WORKSPACE_MODE.ORGANIZATION })
    await expect(
      createFromPolicy(org.memberId, await forgedOrganizationPolicy(org))
    ).rejects.toBeInstanceOf(WorkspaceCreationContextChangedError)
  })

  /** `past_due` still governs (so the grant is read) but no longer admits organization workspaces. */
  it('gives a member of a past-due organization no personal fallback despite the grant', async () => {
    const org = await createOrganization({ name: 'enterprise', status: 'past_due' })
    await addGroup(org, { isDefault: true, config: { allowMemberWorkspaceCreation: true } })

    const policy = await getWorkspaceCreationPolicy({ userId: org.memberId })
    expect(policy).toMatchObject({
      canCreate: false,
      workspaceMode: WORKSPACE_MODE.ORGANIZATION,
      blockedReasonCode: 'organization-subscription-inactive',
    })
  })
})
