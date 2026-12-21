/**
 * A directory pushing a whole organization at once, against real PostgreSQL: user creates, group
 * pushes, the member workspace each join queues, and members signing in all run side by side.
 * None of them may wait out another's organization lock, and seats still cap admission.
 */

import { authMock } from '@sim/testing/mocks/auth.mock'
import { envFlagsMock } from '@sim/testing/mocks/env-flags.mock'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/auth', () => authMock)
vi.mock('@/lib/core/config/env-flags', () => ({
  ...envFlagsMock,
  isBillingEnabled: true,
  isScimEnabled: true,
}))

import type { Principal } from '@sim/auth/principal'
import { db } from '@sim/db'
import {
  account,
  member,
  organization,
  permissions,
  project,
  scimConnection,
  scimGroupMapping,
  scimGroupMember,
  scimUser,
  ssoDomain,
  ssoProvider,
  subscription,
  user,
  workspace,
} from '@sim/db/schema'
import { insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { sleep } from '@sim/utils/helpers'
import { generateId } from '@sim/utils/id'
import { and, count, eq, inArray, isNotNull, sql } from 'drizzle-orm'
import { admitSsoUser } from '@/lib/auth/sso/application/admit-sso-user'
import { ensureMemberWorkspace } from '@/lib/workspaces/member-workspaces/provision'
import { createScimGroup, patchScimGroup } from '@/ee/scim/lib/application/groups/manage-groups'
import { provisionScimUser } from '@/ee/scim/lib/application/users/provision-user'
import { patchScimUser, replaceScimUser } from '@/ee/scim/lib/application/users/update-user'
import { ScimError } from '@/ee/scim/lib/protocol/errors'
import { buildOrderKey } from '@/ee/scim/lib/repository/users'

/** Longer than the 5s organization lock timeout, so anything queued behind a holder fails. */
const HOLD_SECONDS = 8

const organizationIds: string[] = []
const userIds: string[] = []
const cleanups: (() => Promise<void>)[] = []

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
  if (organizationIds.length > 0) {
    await db.delete(workspace).where(inArray(workspace.organizationId, organizationIds))
    await db.delete(project).where(inArray(project.organizationId, organizationIds))
    await db.delete(subscription).where(inArray(subscription.referenceId, organizationIds))
    await db.delete(organization).where(inArray(organization.id, organizationIds.splice(0)))
  }
  if (userIds.length > 0) await db.delete(user).where(inArray(user.id, userIds.splice(0)))
})

interface Directory {
  organizationId: string
  connectionId: string
  domain: string
  providerId: string
  principal: Principal
}

async function seedDirectory(options: {
  seats: number
  memberWorkspaces: boolean
}): Promise<Directory> {
  const organizationId = generateId()
  const domain = `${organizationId.toLowerCase()}.burst.test`
  organizationIds.push(organizationId)
  await db.insert(organization).values({
    id: organizationId,
    name: 'Provisioning burst',
    slug: organizationId,
    memberWorkspacesEnabled: options.memberWorkspaces,
  })
  const [ownerId] = await seedAccounts(domain, 1)
  await db
    .insert(member)
    .values({ id: generateId(), organizationId, userId: ownerId, role: 'owner' })
  const now = new Date()
  await db.insert(subscription).values({
    id: generateId(),
    plan: 'enterprise',
    referenceId: organizationId,
    status: 'active',
    seats: options.seats,
    metadata: { plan: 'enterprise', referenceId: organizationId, seats: options.seats },
    periodStart: now,
    periodEnd: new Date(now.getTime() + 86_400_000),
  })
  await db.insert(ssoDomain).values({
    id: generateId(),
    organizationId,
    domain,
    status: 'verified',
    verificationToken: generateId(),
  })
  const providerId = `burst-${generateId()}`
  await db.insert(ssoProvider).values({
    id: generateId(),
    providerId,
    issuer: 'https://idp.burst.test',
    domain,
    userId: ownerId,
    organizationId,
  })
  const connectionId = generateId()
  await db.insert(scimConnection).values({ id: connectionId, organizationId, status: 'active' })
  return {
    organizationId,
    connectionId,
    domain,
    providerId,
    principal: {
      kind: 'scim_connection',
      organizationId,
      connectionId,
      credentialId: generateId(),
      scopes: ['users:write', 'groups:write'],
    },
  }
}

/** Sim accounts on the organization's verified domain, as people who signed up before the rollout. */
async function seedAccounts(domain: string, total: number): Promise<string[]> {
  const now = new Date()
  const rows = Array.from({ length: total }, () => {
    const id = generateId()
    return {
      id,
      name: 'Burst person',
      email: `${id.toLowerCase()}@${domain}`,
      emailVerified: true,
      createdAt: now,
      updatedAt: now,
    }
  })
  for (let start = 0; start < rows.length; start += 1_000) {
    await db.insert(user).values(rows.slice(start, start + 1_000))
  }
  userIds.push(...rows.map((row) => row.id))
  return rows.map((row) => row.id)
}

function attributesFor(directory: Directory, userId: string) {
  const email = `${userId.toLowerCase()}@${directory.domain}`
  return {
    userName: email,
    active: true,
    name: { formatted: 'Burst person' },
    emails: [{ value: email, primary: true }],
  }
}

function provision(directory: Directory, userId: string) {
  return provisionScimUser.execute({
    principal: directory.principal,
    input: { attributes: attributesFor(directory, userId) },
  })
}

/**
 * Runs a directory write the way an identity provider does: a 503 from a full directory pool means
 * "retry shortly", so it is sent again until it lands. A loaded runner can keep every directory
 * connection busy past the pool's wait; only a refusal of another kind counts as a failure.
 */
async function asDirectory<T>(write: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await write()
    } catch (error) {
      if (!(error instanceof ScimError && error.status === 503) || attempt >= 30) throw error
      await sleep(100 * attempt)
    }
  }
}

/** A member who signs in through the organization's SSO provider. */
async function seedSsoMember(directory: Directory): Promise<string> {
  const userId = await seedSsoAccount(directory)
  await db.insert(member).values({
    id: generateId(),
    organizationId: directory.organizationId,
    userId,
    role: 'member',
  })
  return userId
}

/** An account linked to the organization's SSO provider, signing in for the first time. */
async function seedSsoAccount(directory: Directory): Promise<string> {
  const [userId] = await seedAccounts(directory.domain, 1)
  await db.insert(account).values({
    id: generateId(),
    accountId: generateId(),
    providerId: directory.providerId,
    userId,
    createdAt: new Date(),
    updatedAt: new Date(),
  })
  return userId
}

function signIn(directory: Directory, userId: string) {
  return admitSsoUser.execute({
    principal: { kind: 'session', userId, sessionId: generateId() },
    input: { providerId: directory.providerId },
  })
}

/** Directory users already provisioned, written directly so a large directory seeds quickly. */
async function seedDirectoryUsers(
  directory: Directory,
  total: number
): Promise<{ scimUserIds: string[]; userIds: string[] }> {
  const accounts = await seedAccounts(directory.domain, total)
  const createdAt = new Date()
  const rows = accounts.map((userId) => {
    const id = generateId()
    const attributes = attributesFor(directory, userId)
    return {
      id,
      connectionId: directory.connectionId,
      userId,
      userName: attributes.userName,
      active: true,
      attributes,
      orderKey: buildOrderKey(createdAt, id),
      createdAt,
      updatedAt: createdAt,
    }
  })
  for (let start = 0; start < rows.length; start += 1_000) {
    await db.insert(scimUser).values(rows.slice(start, start + 1_000))
  }
  return { scimUserIds: rows.map((row) => row.id), userIds: accounts }
}

/**
 * Makes every insert or update of `table` matching `condition` sleep, standing in for a slow write
 * that holds its transaction's locks meanwhile.
 */
async function slowWrites(
  table: string,
  event: 'INSERT' | 'UPDATE',
  condition: string,
  seconds: number
) {
  const name = `burst_slow_${generateId().replaceAll('-', '_').toLowerCase()}`
  await db.execute(
    sql.raw(`CREATE FUNCTION ${name}() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN PERFORM pg_sleep(${seconds}); RETURN NEW; END $$`)
  )
  await db.execute(
    sql.raw(`CREATE TRIGGER ${name} BEFORE ${event} ON ${table} FOR EACH ROW
      WHEN (${condition}) EXECUTE FUNCTION ${name}()`)
  )
  cleanups.push(async () => {
    await db.execute(sql.raw(`DROP TRIGGER ${name} ON ${table}`))
    await db.execute(sql.raw(`DROP FUNCTION ${name}()`))
  })
}

/** Sessions of this test's database inside `pg_sleep`. */
async function sleepingSessions(): Promise<number> {
  const [row] = await db.execute<{ sleeping: number }>(
    sql`SELECT count(*)::int AS sleeping FROM pg_stat_activity
      WHERE wait_event = 'PgSleep' AND datname = current_database()`
  )
  return row?.sleeping ?? 0
}

/** Waits until some session is inside `pg_sleep`, so the work started next overlaps its hold. */
async function waitForSleeper() {
  await expect.poll(sleepingSessions, { timeout: 10_000, interval: 50 }).toBeGreaterThan(0)
}

/** Holds an advisory lock on a connection of its own, as a write still in flight would. */
function holdAdvisoryLock(key: string, seconds: number) {
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`)
    await tx.execute(sql`SELECT pg_sleep(${seconds})`)
  })
}

async function countMembers(organizationId: string): Promise<number> {
  const [row] = await db
    .select({ value: count() })
    .from(member)
    .where(eq(member.organizationId, organizationId))
  return row?.value ?? 0
}

function rejectionsOf(results: PromiseSettledResult<unknown>[]): unknown[] {
  return results.flatMap((result) => (result.status === 'rejected' ? [result.reason] : []))
}

describe('a directory provisioning an organization at once', () => {
  it('admits, sets up, signs in and re-syncs people while a member workspace is mid-setup', async () => {
    const directory = await seedDirectory({ seats: 1_000, memberWorkspaces: true })
    const { organizationId } = directory
    const signingIn = await seedSsoMember(directory)
    const [resynced] = await seedAccounts(directory.domain, 1)
    const existing = await provision(directory, resynced)
    const [settingUp] = await seedAccounts(directory.domain, 1)
    await db
      .insert(member)
      .values({ id: generateId(), organizationId, userId: settingUp, role: 'member' })
    const joiners = await seedAccounts(directory.domain, 200)

    await slowWrites('workflow', 'INSERT', `NEW.user_id = '${settingUp}'`, HOLD_SECONDS)
    const heldSetup = ensureMemberWorkspace({ organizationId, userId: settingUp })
    await waitForSleeper()

    const results = await Promise.allSettled([
      ...joiners.map(async (userId) => {
        await asDirectory(() => provision(directory, userId))
        return ensureMemberWorkspace({ organizationId, userId })
      }),
      signIn(directory, signingIn),
      asDirectory(() =>
        replaceScimUser.execute({
          principal: directory.principal,
          input: {
            scimUserId: existing.scimUserId,
            attributes: attributesFor(directory, resynced),
          },
        })
      ),
    ])

    expect(rejectionsOf(results)).toEqual([])
    expect(
      results
        .slice(0, joiners.length)
        .map((result) => result.status === 'fulfilled' && result.value)
    ).toEqual(joiners.map(() => 'created'))
    expect(await heldSetup).toBe('created')
    /** Owner, the member signing in, the re-synced user, the member mid-setup, and every joiner. */
    expect(await countMembers(organizationId)).toBe(4 + joiners.length)
    const memberWorkspaces = await db
      .select({ memberUserId: workspace.memberUserId })
      .from(workspace)
      .where(and(eq(workspace.organizationId, organizationId), isNotNull(workspace.memberUserId)))
    expect(memberWorkspaces.map((row) => row.memberUserId).sort()).toEqual(
      [...joiners, settingUp].sort()
    )
  }, 180_000)

  it('never admits more members than the organization has seats', async () => {
    /**
     * The owner holds one seat. Without the seat lock, admissions racing three at a time through
     * the directory pool overshoot the cap unless the cap happens to fall on a batch boundary;
     * forty more seats does not.
     */
    const seats = 41
    const directory = await seedDirectory({ seats, memberWorkspaces: false })
    const joiners = await seedAccounts(directory.domain, 70)
    const signingUp = []
    for (let index = 0; index < 15; index++) signingUp.push(await seedSsoAccount(directory))
    /** Widens the window between counting seats and committing the new member. */
    await slowWrites(
      'member',
      'INSERT',
      `NEW.organization_id = '${directory.organizationId}'`,
      0.05
    )

    const [provisioned, signedIn] = await Promise.all([
      Promise.allSettled(joiners.map((userId) => asDirectory(() => provision(directory, userId)))),
      Promise.all(signingUp.map((userId) => signIn(directory, userId))),
    ])

    for (const error of rejectionsOf(provisioned)) {
      expect(error).toBeInstanceOf(ScimError)
      expect(error).toMatchObject({ status: 409 })
    }
    for (const outcome of signedIn) {
      expect(['provisioned', 'denied']).toContain(outcome.kind)
      if (outcome.kind === 'denied') expect(outcome.reason).toBe('seats-unavailable')
    }
    const admitted =
      provisioned.filter((result) => result.status === 'fulfilled').length +
      signedIn.filter((outcome) => outcome.kind === 'provisioned').length
    expect(admitted).toBe(seats - 1)
    expect(await countMembers(directory.organizationId)).toBe(seats)
  }, 180_000)

  it('admits people and signs members in while a large group is pushed', async () => {
    const directory = await seedDirectory({ seats: 10_000, memberWorkspaces: false })
    const { scimUserIds: everyone, userIds } = await seedDirectoryUsers(directory, 5_000)
    const signingIn = await seedSsoMember(directory)
    const joiners = await seedAccounts(directory.domain, 50)
    const team = await createScimGroup.execute({
      principal: directory.principal,
      input: { group: { displayName: 'Engineering', memberIds: [] } },
    })
    /**
     * One person in both pushes is mid-change elsewhere. Neither group is mapped, so neither push
     * changes anyone's access and has no reason to wait for that person.
     */
    const heldPerson = holdAdvisoryLock(`${userIds[0]}:${directory.organizationId}`, HOLD_SECONDS)
    await waitForSleeper()

    const [allStaff, ...rest] = await Promise.allSettled([
      asDirectory(() =>
        createScimGroup.execute({
          principal: directory.principal,
          input: { group: { displayName: 'All staff', memberIds: everyone } },
        })
      ),
      asDirectory(() =>
        patchScimGroup.execute({
          principal: directory.principal,
          input: {
            groupId: team.groupId,
            operations: [
              {
                op: 'add',
                path: 'members',
                value: everyone.slice(0, 1_000).map((value) => ({ value })),
              },
            ],
          },
        })
      ),
      signIn(directory, signingIn),
      ...joiners.map((userId) => asDirectory(() => provision(directory, userId))),
    ])

    expect(rejectionsOf([allStaff, ...rest])).toEqual([])
    await heldPerson
    const groupSizes = await db
      .select({ groupId: scimGroupMember.groupId, value: count() })
      .from(scimGroupMember)
      .where(
        inArray(scimGroupMember.groupId, [
          team.groupId,
          allStaff.status === 'fulfilled' ? allStaff.value.groupId : '',
        ])
      )
      .groupBy(scimGroupMember.groupId)
    expect(Object.fromEntries(groupSizes.map((row) => [row.groupId, row.value]))).toEqual({
      [team.groupId]: 1_000,
      ...(allStaff.status === 'fulfilled' ? { [allStaff.value.groupId]: 5_000 } : {}),
    })
    /** Owner, the member signing in, and every joiner. */
    expect(await countMembers(directory.organizationId)).toBe(2 + joiners.length)
  }, 300_000)

  it('still grants a mapped group its access when members are added in bulk', async () => {
    const directory = await seedDirectory({ seats: 100, memberWorkspaces: false })
    const people = await seedAccounts(directory.domain, 5)
    const provisioned = await Promise.all(people.map((userId) => provision(directory, userId)))
    const [ownerRow] = await db
      .select({ userId: member.userId })
      .from(member)
      .where(and(eq(member.organizationId, directory.organizationId), eq(member.role, 'owner')))
    const workspaceId = generateId()
    await insertWorkspaceFixture(db, {
      id: workspaceId,
      name: 'Mapped',
      ownerId: ownerRow.userId,
      billedAccountUserId: ownerRow.userId,
      organizationId: directory.organizationId,
      workspaceMode: 'organization',
    })
    const group = await createScimGroup.execute({
      principal: directory.principal,
      input: { group: { displayName: 'Mapped', memberIds: [] } },
    })
    await db.insert(scimGroupMapping).values({
      id: generateId(),
      groupId: group.groupId,
      targetKind: 'workspace',
      workspaceId,
      permissionType: 'write',
    })

    await patchScimGroup.execute({
      principal: directory.principal,
      input: {
        groupId: group.groupId,
        operations: [
          {
            op: 'add',
            path: 'members',
            value: provisioned.map((result) => ({ value: result.scimUserId })),
          },
        ],
      },
    })

    const granted = await db
      .select({ userId: permissions.userId, permissionType: permissions.permissionType })
      .from(permissions)
      .where(and(eq(permissions.entityId, workspaceId), inArray(permissions.userId, people)))
    expect(granted.map((row) => [row.userId, row.permissionType]).sort()).toEqual(
      people.map((userId) => [userId, 'write']).sort()
    )
  }, 120_000)
  it('runs the per-person work of every admission side by side under a seat cap', async () => {
    const directory = await seedDirectory({ seats: 100, memberWorkspaces: false })
    const joiners = await seedAccounts(directory.domain, 9)
    await slowWrites('scim_user', 'INSERT', `NEW.connection_id = '${directory.connectionId}'`, 0.5)

    let mostAtOnce = 0
    let settled = false
    const watching = (async () => {
      while (!settled) {
        mostAtOnce = Math.max(mostAtOnce, await sleepingSessions())
        await sleep(25)
      }
    })()
    const results = await Promise.allSettled(joiners.map((userId) => provision(directory, userId)))
    settled = true
    await watching

    expect(rejectionsOf(results)).toEqual([])
    /** Only the seat count and the member insert are ordered; each person's directory record is not. */
    expect(mostAtOnce).toBeGreaterThan(1)
    expect(await countMembers(directory.organizationId)).toBe(1 + joiners.length)
  }, 120_000)

  it('answers an unchanged update against a change to the same person still in flight', async () => {
    const directory = await seedDirectory({ seats: 100, memberWorkspaces: false })
    const [personId] = await seedAccounts(directory.domain, 1)
    const provisioned = await provision(directory, personId)
    await slowWrites(
      'scim_user',
      'UPDATE',
      `NEW.id = '${provisioned.scimUserId}' AND NEW.active = false`,
      2
    )
    const setActive = (value: boolean) =>
      patchScimUser.execute({
        principal: directory.principal,
        input: {
          scimUserId: provisioned.scimUserId,
          operations: [{ op: 'replace', path: 'active', value }],
        },
      })

    const deactivating = setActive(false)
    await waitForSleeper()
    await setActive(true)
    await deactivating

    const [stored] = await db
      .select({ active: scimUser.active })
      .from(scimUser)
      .where(eq(scimUser.id, provisioned.scimUserId))
    const [person] = await db
      .select({ suspendedAt: user.suspendedAt })
      .from(user)
      .where(eq(user.id, personId))
    /** The directory's last word was "active", so the person ends active and not suspended. */
    expect(stored?.active).toBe(true)
    expect(person?.suspendedAt).toBeNull()
  }, 60_000)

  it('tells the directory to retry when every directory connection is waiting', async () => {
    const directory = await seedDirectory({ seats: 100, memberWorkspaces: false })
    const joiners = await seedAccounts(directory.domain, 6)
    const heldOrganization = holdAdvisoryLock(
      `organization-mutation:${directory.organizationId}`,
      HOLD_SECONDS
    )
    await waitForSleeper()

    const results = await Promise.allSettled(joiners.map((userId) => provision(directory, userId)))
    await heldOrganization

    expect(results.filter((result) => result.status === 'fulfilled')).toEqual([])
    const busy = rejectionsOf(results).filter(
      (error) => error instanceof ScimError && error.status === 503
    )
    expect(busy).toHaveLength(joiners.length - 3)
    for (const error of busy) expect(error).toMatchObject({ headers: { 'Retry-After': '5' } })
  }, 60_000)
  it('answers a directory re-sync at once while every directory connection is waiting', async () => {
    const directory = await seedDirectory({ seats: 100, memberWorkspaces: false })
    const [resynced] = await seedAccounts(directory.domain, 1)
    const existing = await provision(directory, resynced)
    const joiners = await seedAccounts(directory.domain, 3)
    const heldOrganization = holdAdvisoryLock(
      `organization-mutation:${directory.organizationId}`,
      HOLD_SECONDS
    )
    await waitForSleeper()
    const blocked = Promise.allSettled(joiners.map((userId) => provision(directory, userId)))
    await expect
      .poll(
        async () => {
          const [row] = await db.execute<{ waiting: number }>(
            sql`SELECT count(*)::int AS waiting FROM pg_stat_activity
              WHERE wait_event_type = 'Lock' AND datname = current_database()`
          )
          return row?.waiting ?? 0
        },
        { timeout: 10_000, interval: 50 }
      )
      .toBeGreaterThanOrEqual(joiners.length)

    const startedAt = Date.now()
    const resync = await replaceScimUser.execute({
      principal: directory.principal,
      input: { scimUserId: existing.scimUserId, attributes: attributesFor(directory, resynced) },
    })
    const tookMs = Date.now() - startedAt
    await Promise.all([heldOrganization, blocked])

    expect(resync.outcome).toBeNull()
    /** Well inside the wait after which a directory write is refused with 503. */
    expect(tookMs).toBeLessThan(2_000)
  }, 60_000)
})
