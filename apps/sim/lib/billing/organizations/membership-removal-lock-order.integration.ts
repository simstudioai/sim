import { db } from '@sim/db'
import {
  invitation,
  invitationWorkspaceGrant,
  member,
  organization,
  permissionAccessRequest,
  permissions,
  user,
  workspace,
} from '@sim/db/schema'
import { readTestDatabaseUrl } from '@sim/db/testing/test-infrastructure'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { createDeferred } from '@sim/testing/helpers/deferred'
import { generateId } from '@sim/utils/id'
import { eq, inArray, sql } from 'drizzle-orm'
import { afterAll, describe, expect, it } from 'vitest'
import {
  removeExternalUserFromOrganizationWorkspaces,
  removeUserFromOrganization,
  transferUserBetweenOrganizations,
} from '@/lib/billing/organizations/membership'
import { lockWorkspaceStorageForMutationInTx } from '@/lib/billing/storage/tracking'
import { archiveProjectInTransaction } from '@/lib/projects/lifecycle'

readTestDatabaseUrl()

const userIds: string[] = []
const workspaceIds: string[] = []
const organizationIds: string[] = []

afterAll(async () => {
  if (workspaceIds.length) await deleteWorkspaceFixture(db, inArray(workspace.id, workspaceIds))
  if (organizationIds.length)
    await db.delete(organization).where(inArray(organization.id, organizationIds))
  if (userIds.length) await db.delete(user).where(inArray(user.id, userIds))
})

/**
 * An organization, a workspace its owner pays for, and someone about to leave who administers the
 * workspace: a member of the organization, or an external collaborator without a membership.
 */
async function seedDeparture(options: { external?: boolean } = {}) {
  const ownerId = generateId()
  const departingId = generateId()
  const organizationId = generateId()
  const workspaceId = generateId()
  const memberId = generateId()
  userIds.push(ownerId, departingId)
  organizationIds.push(organizationId)
  workspaceIds.push(workspaceId)

  await db.insert(user).values(
    [ownerId, departingId].map((id) => ({
      id,
      name: 'Lock order fixture',
      email: `${id}@example.test`,
      emailVerified: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    }))
  )
  await db
    .insert(organization)
    .values({ id: organizationId, name: 'Lock order', slug: organizationId })
  await db.insert(member).values([
    { id: generateId(), organizationId, userId: ownerId, role: 'owner', createdAt: new Date() },
    ...(options.external
      ? []
      : [
          {
            id: memberId,
            organizationId,
            userId: departingId,
            role: 'member',
            createdAt: new Date(),
          },
        ]),
  ])
  await insertWorkspaceFixture(db, {
    id: workspaceId,
    name: 'Lock order',
    ownerId,
    billedAccountUserId: ownerId,
    organizationId,
    workspaceMode: 'organization',
  })
  await db.insert(permissions).values(
    [ownerId, departingId].map((userId) => ({
      id: generateId(),
      userId,
      entityType: 'workspace',
      entityId: workspaceId,
      permissionType: 'admin' as const,
    }))
  )
  return { ownerId, departingId, organizationId, workspaceId, memberId }
}

type Departure = Awaited<ReturnType<typeof seedDeparture>>

/** The backend waiting on `pid`, once there is one. */
async function waitForBlockedBy(pid: number): Promise<number> {
  let blocked: number | undefined
  await expect
    .poll(
      async () => {
        const rows = await db.execute<{ pid: number }>(
          sql`SELECT pid FROM pg_stat_activity WHERE ${pid} = ANY(pg_blocking_pids(pid))`
        )
        blocked = rows[0]?.pid
        return rows.length
      },
      { timeout: 10_000 }
    )
    .toBeGreaterThan(0)
  if (blocked === undefined) throw new Error(`Nothing is waiting on backend ${pid}`)
  return blocked
}

/** Files a pending request by the departing person for the workspace; reads its status back. */
async function seedRequest({ departingId, organizationId, workspaceId }: Departure) {
  const id = generateId()
  await db.insert(permissionAccessRequest).values({
    id,
    organizationId,
    requesterId: departingId,
    workspaceId,
    scopeKey: `workspace:${workspaceId}`,
    targetKey: 'feature:hideTablesTab',
    target: { kind: 'feature', configKey: 'hideTablesTab' },
    targetLabel: 'Tables',
    membershipId: 'fixture',
  })
  return async () => {
    const [row] = await db
      .select({ status: permissionAccessRequest.status })
      .from(permissionAccessRequest)
      .where(eq(permissionAccessRequest.id, id))
    return row.status
  }
}

/** Sends the departing person a pending invitation to the workspace; reads its status back. */
async function seedInvitation({ ownerId, departingId, organizationId, workspaceId }: Departure) {
  const id = generateId()
  await db.insert(invitation).values({
    id,
    kind: 'workspace',
    email: `${departingId}@example.test`,
    inviterId: ownerId,
    organizationId,
    membershipIntent: 'external',
    role: 'member',
    status: 'pending',
    token: generateId(),
    expiresAt: new Date(Date.now() + 60 * 60 * 1000),
  })
  await db
    .insert(invitationWorkspaceGrant)
    .values({ id: generateId(), invitationId: id, workspaceId, permission: 'read' })
  return async () => {
    const [row] = await db
      .select({ status: invitation.status })
      .from(invitation)
      .where(eq(invitation.id, id))
    return row.status
  }
}

const removeMember = ({ departingId, organizationId, memberId }: Departure) =>
  removeUserFromOrganization({
    organizationId,
    userId: departingId,
    memberId,
    skipBillingLogic: true,
    onError: 'throw',
  })

async function transferMember({ departingId, organizationId }: Departure) {
  const destinationOrganizationId = generateId()
  organizationIds.push(destinationOrganizationId)
  await db.insert(organization).values({
    id: destinationOrganizationId,
    name: 'Destination',
    slug: destinationOrganizationId,
  })
  return transferUserBetweenOrganizations({
    userId: departingId,
    sourceOrganizationId: organizationId,
    destinationOrganizationId,
    role: 'member',
  })
}

const removeExternal = ({ departingId, organizationId }: Departure) =>
  removeExternalUserFromOrganizationWorkspaces({ userId: departingId, organizationId })

describe('organization member removal lock order', () => {
  it('does not deadlock with a storage writer that holds a workspace row and then locks its organization payer', async () => {
    const departure = await seedDeparture()
    const { organizationId, workspaceId, memberId } = departure

    // The storage writer's order: the workspace row, then the organization payer row.
    const holdingWorkspace = createDeferred<number>()
    const removalBlocked = createDeferred<void>()
    const writer = db.transaction(async (tx) => {
      await lockWorkspaceStorageForMutationInTx(tx, workspaceId)
      const [connection] = await tx.execute<{ pid: number }>(sql`SELECT pg_backend_pid() AS pid`)
      holdingWorkspace.resolve(connection.pid)
      await removalBlocked.promise
      await tx
        .select({ id: organization.id })
        .from(organization)
        .where(eq(organization.id, organizationId))
        .for('no key update')
    })

    const writerPid = await holdingWorkspace.promise
    const removal = removeMember(departure)
    try {
      await waitForBlockedBy(writerPid)
    } finally {
      removalBlocked.resolve()
    }

    const [writerOutcome, removalOutcome] = await Promise.allSettled([writer, removal])
    expect(writerOutcome).toEqual({ status: 'fulfilled', value: undefined })
    expect(removalOutcome).toMatchObject({ status: 'fulfilled', value: { success: true } })
    expect(await db.select({ id: member.id }).from(member).where(eq(member.id, memberId))).toEqual(
      []
    )
  })

  it.each([
    { path: 'a member removal', record: 'access request', depart: removeMember, seed: seedRequest },
    { path: 'a member removal', record: 'invitation', depart: removeMember, seed: seedInvitation },
    {
      path: 'a member transfer',
      record: 'access request',
      depart: transferMember,
      seed: seedRequest,
    },
    {
      path: 'a member transfer',
      record: 'invitation',
      depart: transferMember,
      seed: seedInvitation,
    },
    {
      path: 'an external collaborator removal',
      record: 'invitation',
      depart: removeExternal,
      seed: seedInvitation,
      external: true,
    },
  ])(
    'does not deadlock $path with deleting the project of the workspace their pending $record is for',
    async ({ depart, seed, external }) => {
      const departure = await seedDeparture({ external })
      const status = await seed(departure)

      const [{ projectId }] = await db
        .select({ projectId: workspace.projectId })
        .from(workspace)
        .where(eq(workspace.id, departure.workspaceId))

      /**
       * Holds the workspace row, so the deletion waits with its project locked. It skips the
       * invitation locks its use case takes first, which would serialize it with the departure
       * before either cancels.
       */
      const holding = createDeferred<number>()
      const release = createDeferred<void>()
      const holder = db.transaction(async (tx) => {
        await tx
          .select({ id: workspace.id })
          .from(workspace)
          .where(eq(workspace.id, departure.workspaceId))
          .for('update')
        const [connection] = await tx.execute<{ pid: number }>(sql`SELECT pg_backend_pid() AS pid`)
        holding.resolve(connection.pid)
        await release.promise
      })
      const holderPid = await holding.promise
      const deletion = db.transaction((tx) =>
        archiveProjectInTransaction(tx, projectId, { kind: 'system' })
      )
      let leaving: ReturnType<typeof depart> | undefined
      try {
        const deletionPid = await waitForBlockedBy(holderPid)
        leaving = depart(departure)
        await waitForBlockedBy(deletionPid)
      } finally {
        release.resolve()
        await holder
      }

      const [deletionOutcome, leavingOutcome] = await Promise.allSettled([deletion, leaving])
      expect(deletionOutcome).toMatchObject({
        status: 'fulfilled',
        value: [{ workspaceId: departure.workspaceId }],
      })
      expect(leavingOutcome).toMatchObject({ status: 'fulfilled', value: { success: true } })
      expect(await status()).toBe('cancelled')
    }
  )
})
