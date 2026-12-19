/** Directory provisioning, demotion and remapping, and rolled-back directory writes, stop only committed removals. */

import { authMock } from '@sim/testing/mocks/auth.mock'
import { envFlagsMock } from '@sim/testing/mocks/env-flags.mock'
import { afterAll, describe, expect, it, vi } from 'vitest'

const { inheritedEnv, worker } = await vi.hoisted(async () => {
  const { createServer } = await import('node:http')
  const worker = {
    stops: [] as string[],
    /** Streams whose Stop the worker cannot take, as during an outage. */
    unreachable: new Set<string>(),
  }
  const server = createServer(async (request, response) => {
    let raw = ''
    for await (const chunk of request) raw += chunk
    const body = raw ? JSON.parse(raw) : {}
    const streamId = String(body.messageId ?? '')
    if (request.url !== '/api/streams/explicit-abort' || worker.unreachable.has(streamId)) {
      response.writeHead(503, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ error: 'Unavailable' }))
      return
    }
    worker.stops.push(streamId)
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end(JSON.stringify({ settled: true }))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as { port: number }
  const inheritedEnv = {
    SIM_AGENT_API_URL: process.env.SIM_AGENT_API_URL,
  }
  process.env.SIM_AGENT_API_URL = `http://127.0.0.1:${port}`
  return { inheritedEnv, worker: Object.assign(worker, { server }) }
})

vi.mock('@/lib/auth', () => authMock)
vi.mock('@/lib/core/config/env-flags', () => ({ ...envFlagsMock, isScimEnabled: true }))

/** Every stream a Stop delivery was started for, recorded when delivery is requested. */
const requestedDeliveries = vi.hoisted(() => [] as string[])
vi.mock('@/lib/mothership/request/application/stop-delivery', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('@/lib/mothership/request/application/stop-delivery')>()
  return {
    ...actual,
    deliverRunStops: (...args: Parameters<typeof actual.deliverRunStops>) => {
      requestedDeliveries.push(...args[0].map((run) => run.streamId))
      actual.deliverRunStops(...args)
    },
  }
})

import { db } from '@sim/db'
import { member, scimGroupMember, ssoDomain } from '@sim/db/schema'
import { generateId } from '@sim/utils/id'
import { eq, sql } from 'drizzle-orm'
import {
  grantWrite,
  hasStop,
  LIVE,
  pushedStops,
  releaseWorker,
  runControl,
  STOPPED,
  seedDirectory,
  seedDirectoryMember,
  seedOrganization,
  seedRun,
  seedUser,
  testStreams,
  useRemovalSuite,
} from '@/lib/mothership/request/application/removal-stops-runs.test-helpers'
import { provisionScimUser } from '@/ee/scim/lib/application/users/provision-user'
import { patchScimUser } from '@/ee/scim/lib/application/users/update-user'
import { PROJECTION_BATCH_SIZE } from '@/ee/scim/lib/projection/reconcile-user'

/** Fails, inside its transaction, any projection that records a grant for this directory user. */
async function refuseGrantsFor(scimUserId: string) {
  const name = `refuse_grant_${scimUserId.replaceAll('-', '_')}`
  await db.execute(
    sql.raw(`CREATE FUNCTION ${name}() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'projection refused'; END $$`)
  )
  await db.execute(
    sql.raw(`CREATE TRIGGER ${name} BEFORE INSERT ON scim_projection_grant FOR EACH ROW
      WHEN (NEW.scim_user_id = '${scimUserId}') EXECUTE FUNCTION ${name}()`)
  )
  return async () => {
    await db.execute(sql.raw(`DROP TRIGGER ${name} ON scim_projection_grant`))
    await db.execute(sql.raw(`DROP FUNCTION ${name}()`))
  }
}

/** Fails, inside its transaction, any write that updates this directory user's record. */
async function refuseUpdatesOf(scimUserId: string) {
  const name = `refuse_update_${scimUserId.replaceAll('-', '_')}`
  await db.execute(
    sql.raw(`CREATE FUNCTION ${name}() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'update refused'; END $$`)
  )
  await db.execute(
    sql.raw(`CREATE TRIGGER ${name} BEFORE UPDATE ON scim_user FOR EACH ROW
      WHEN (NEW.id = '${scimUserId}') EXECUTE FUNCTION ${name}()`)
  )
  return async () => {
    await db.execute(sql.raw(`DROP TRIGGER ${name} ON scim_user`))
    await db.execute(sql.raw(`DROP FUNCTION ${name}()`))
  }
}

const REFUSED = { cause: { message: 'projection refused' } }

/** Directory members, ordered as a projection visits them. */
async function seedDirectoryMembersInOrder(
  connectionId: string,
  organizationId: string,
  count: number
) {
  const members = []
  for (let index = 0; index < count; index += 1) {
    members.push(await seedDirectoryMember(connectionId, organizationId))
  }
  return members.sort((left, right) => (left.scimUserId < right.scimUserId ? -1 : 1))
}

/** Stop deliveries started for this test's runs; one is started before its write returns. */
const requestedStops = () =>
  requestedDeliveries.filter((streamId) => testStreams.has(streamId)).sort()

/** Runs whether or not the suite does, so a skipped suite never leaks the worker or env. */
afterAll(() => releaseWorker(worker, inheritedEnv))

describe('removing a run’s chat, owner or access stops the run', () => {
  useRemovalSuite(worker)

  it('stops an existing member’s runs when first provisioned inactive', async () => {
    const ownerId = await seedUser()
    const { organizationId, workspaceId } = await seedOrganization(ownerId)
    const directory = await seedDirectory(organizationId, { workspaceId })
    const userId = await seedUser()
    await db.insert(member).values({ id: generateId(), userId, organizationId, role: 'member' })
    await grantWrite(userId, workspaceId)
    await db.insert(ssoDomain).values({
      id: generateId(),
      organizationId,
      domain: 'run-removal.test',
      status: 'verified',
      verificationToken: generateId(),
    })
    const run = await seedRun({ userId, workspaceId })

    const provisioned = await provisionScimUser.execute({
      principal: directory.principal,
      input: {
        attributes: {
          userName: `${userId}@run-removal.test`,
          active: false,
          name: { formatted: 'Run removal fixture' },
          emails: [{ value: `${userId}@run-removal.test`, primary: true }],
        },
      },
    })

    expect(provisioned.createdAccount).toBe(false)
    expect(provisioned.resource.active).toBe(false)
    expect(await hasStop(run)).toBe(true)
    await expect.poll(pushedStops).toEqual([run.streamId])
    await patchScimUser.execute({
      principal: directory.principal,
      input: {
        scimUserId: provisioned.scimUserId,
        operations: [{ op: 'replace', path: 'active', value: true }],
      },
    })
    expect(await runControl(run)).toEqual(STOPPED)
  })

  it('does not stop runs when a directory deactivation rolls back', async () => {
    const ownerId = await seedUser()
    const { organizationId, workspaceId } = await seedOrganization(ownerId)
    const directory = await seedDirectory(organizationId, { workspaceId })
    const suspended = await seedDirectoryMember(directory.connectionId, organizationId)
    await grantWrite(suspended.userId, workspaceId)
    const run = await seedRun({ userId: suspended.userId, workspaceId })
    /** The directory record is written after the suspension, in the same transaction. */
    const allowUpdates = await refuseUpdatesOf(suspended.scimUserId)
    try {
      await expect(
        patchScimUser.execute({
          principal: directory.principal,
          input: {
            scimUserId: suspended.scimUserId,
            operations: [{ op: 'replace', path: 'active', value: false }],
          },
        })
      ).rejects.toMatchObject({ cause: { message: 'update refused' } })
    } finally {
      await allowUpdates()
    }

    expect(requestedStops()).toEqual([])
    expect(await hasStop(run)).toBe(false)
    expect(await runControl(run)).toEqual(LIVE)
  })

  it('pushes Stop for a directory demotion that ends an admin’s derived access', async () => {
    const ownerId = await seedUser()
    const { organizationId, workspaceId } = await seedOrganization(ownerId)
    const directory = await seedDirectory(organizationId, { role: 'admin' })
    const demoted = await seedDirectoryMember(directory.connectionId, organizationId)
    await directory.setGroupMembers([demoted.scimUserId])
    const derived = await seedRun({ userId: demoted.userId, workspaceId })

    await directory.setGroupMembers([])

    await expect.poll(pushedStops).toEqual([derived.streamId])
    expect(await runControl(derived)).toEqual(STOPPED)
  })

  it('pushes no Stop when the directory group write that stopped the run rolls back', async () => {
    const ownerId = await seedUser()
    const { organizationId, workspaceId } = await seedOrganization(ownerId)
    const directory = await seedDirectory(organizationId, { workspaceId })
    const [removed, added] = await seedDirectoryMembersInOrder(
      directory.connectionId,
      organizationId,
      2
    )
    await directory.setGroupMembers([removed.scimUserId])
    const run = await seedRun({ userId: removed.userId, workspaceId })
    const allowGrants = await refuseGrantsFor(added.scimUserId)

    try {
      /** The removal is projected first and stops the run; the addition then fails the write. */
      await expect(directory.setGroupMembers([added.scimUserId])).rejects.toMatchObject(REFUSED)
    } finally {
      await allowGrants()
    }

    expect(requestedStops()).toEqual([])
    expect(await hasStop(run)).toBe(false)
    expect(await runControl(run)).toEqual(LIVE)
  })

  it('pushes Stop for a committed batch when a later batch rolls back, and none for that batch', async () => {
    const ownerId = await seedUser()
    const { organizationId, workspaceId } = await seedOrganization(ownerId)
    const directory = await seedDirectory(organizationId, { workspaceId })
    const members = await seedDirectoryMembersInOrder(
      directory.connectionId,
      organizationId,
      PROJECTION_BATCH_SIZE + 2
    )
    const committed = members[0]
    const rolledBack = members[PROJECTION_BATCH_SIZE]
    const refused = members[PROJECTION_BATCH_SIZE + 1]
    await directory.setGroupMembers([committed.scimUserId, rolledBack.scimUserId])
    const committedRun = await seedRun({ userId: committed.userId, workspaceId })
    const rolledBackRun = await seedRun({ userId: rolledBack.userId, workspaceId })
    /** Membership drifts behind the projection's back, as the scheduled pass repairs it. */
    await db.delete(scimGroupMember).where(eq(scimGroupMember.groupId, directory.groupId))
    await db
      .insert(scimGroupMember)
      .values({ id: generateId(), groupId: directory.groupId, scimUserId: refused.scimUserId })
    const allowGrants = await refuseGrantsFor(refused.scimUserId)

    try {
      await expect(
        directory.reconcile(members.map((entry) => entry.scimUserId))
      ).rejects.toMatchObject(REFUSED)
    } finally {
      await allowGrants()
    }

    expect(requestedStops()).toEqual([committedRun.streamId])
    await expect.poll(pushedStops).toEqual([committedRun.streamId])
    expect(await runControl(committedRun)).toEqual(STOPPED)
    expect(await hasStop(rolledBackRun)).toBe(false)
    expect(await runControl(rolledBackRun)).toEqual(LIVE)
  })

  it('keeps a demoted admin’s run when the same pass grants its workspace', async () => {
    const ownerId = await seedUser()
    const { organizationId, workspaceId } = await seedOrganization(ownerId)
    const directory = await seedDirectory(organizationId, { role: 'admin' })
    const demoted = await seedDirectoryMember(directory.connectionId, organizationId)
    await directory.setGroupMembers([demoted.scimUserId])
    const run = await seedRun({ userId: demoted.userId, workspaceId })

    await directory.remap({ workspaceId })
    await directory.reconcile([demoted.scimUserId])

    expect(requestedStops()).toEqual([])
    expect(await hasStop(run)).toBe(false)
    expect(await runControl(run)).toEqual(LIVE)
  })

  it('keeps a run when the same pass trades its workspace grant for the admin role', async () => {
    const ownerId = await seedUser()
    const { organizationId, workspaceId } = await seedOrganization(ownerId)
    const directory = await seedDirectory(organizationId, { workspaceId })
    const promoted = await seedDirectoryMember(directory.connectionId, organizationId)
    await directory.setGroupMembers([promoted.scimUserId])
    const run = await seedRun({ userId: promoted.userId, workspaceId })

    await directory.remap({ role: 'admin' })
    await directory.reconcile([promoted.scimUserId])

    expect(requestedStops()).toEqual([])
    expect(await hasStop(run)).toBe(false)
    expect(await runControl(run)).toEqual(LIVE)
  })
})
