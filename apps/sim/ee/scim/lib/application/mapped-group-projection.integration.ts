/**
 * A directory pushing a large group mapped to a workspace, against real PostgreSQL. The write
 * commits its membership with one batch projected and projects everyone else a batch per
 * transaction, so admissions, sign-ins and invitations in the same organization get through
 * meanwhile; the grants still converge on exactly the group, a removal mid-way leaves no access,
 * and a batch that fails is repaired by the next reconcile.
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

/** Every transaction that took the organization mutation lock, whatever the mode. */
const lockingTransactions = vi.hoisted(() => new Set<unknown>())
vi.mock('@/lib/billing/organizations/membership', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/billing/organizations/membership')>()
  const { sql } = await import('drizzle-orm')
  return {
    ...actual,
    acquireOrganizationMutationLock: async (
      ...args: Parameters<typeof actual.acquireOrganizationMutationLock>
    ) => {
      /** By transaction id, so a person's savepoint counts as the transaction it belongs to. */
      const [row] = await args[0].execute<{ id: string }>(sql`SELECT txid_current()::text AS id`)
      lockingTransactions.add(row?.id)
      return actual.acquireOrganizationMutationLock(...args)
    },
  }
})

/** While set, the organization is no longer entitled to SCIM, as if its plan lapsed mid-request. */
const entitlement = vi.hoisted(() => ({ lapsed: false }))
vi.mock('@/lib/scim/entitlement', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/scim/entitlement')>()
  return {
    ...actual,
    isScimEntitledForOrganization: (
      ...args: Parameters<typeof actual.isScimEntitledForOrganization>
    ) =>
      entitlement.lapsed ? Promise.resolve(false) : actual.isScimEntitledForOrganization(...args),
  }
})

/** While set, a group write's own pass over its deferred people never runs, as if its process died. */
const inline = vi.hoisted(() => ({ skipped: false }))
vi.mock('@/ee/scim/lib/projection/deferred', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/ee/scim/lib/projection/deferred')>()
  return {
    ...actual,
    projectDeferredUsersNow: (eventId: string) =>
      inline.skipped ? Promise.resolve() : actual.projectDeferredUsersNow(eventId),
  }
})

import type { Principal } from '@sim/auth/principal'
import { db } from '@sim/db'
import {
  account,
  invitation,
  member,
  organization,
  outboxEvent,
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
import { noop, sleep } from '@sim/utils/helpers'
import { generateId } from '@sim/utils/id'
import { and, count, eq, inArray, sql } from 'drizzle-orm'
/**
 * Accepting an invitation imports this on demand, and its module graph is large. Loaded there, it
 * blocks this process, which also runs the projection, while a batch holds the organization lock.
 */
import '@/lib/auth/active-organization'
import { admitSsoUser } from '@/lib/auth/sso/application/admit-sso-user'
import { acquireOrganizationMutationLock } from '@/lib/billing/organizations/membership'
import { processOutboxEventById } from '@/lib/core/outbox/service'
import { capLockTimeout, setLockTimeout } from '@/lib/db/advisory-locks'
import { acceptInvitation } from '@/lib/invitations/core'
import { SCIM_DEFERRED_PROJECTION_EVENT } from '@/lib/scim/projection/events'
import {
  createScimGroup,
  deleteScimGroup,
  patchScimGroup,
  replaceScimGroup,
} from '@/ee/scim/lib/application/groups/manage-groups'
import { provisionScimUser } from '@/ee/scim/lib/application/users/provision-user'
import { patchScimUser, replaceScimUser } from '@/ee/scim/lib/application/users/update-user'
import { scimProjectionOutboxHandlers } from '@/ee/scim/lib/projection/deferred'
import {
  PROJECTION_BATCH_SIZE,
  reconcileUsersProjectionWithin,
} from '@/ee/scim/lib/projection/reconcile-user'
import { ScimError } from '@/ee/scim/lib/protocol/errors'
import { reconcileConnection, runScimReconcileSweep } from '@/ee/scim/lib/reconcile/job'
import { buildOrderKey } from '@/ee/scim/lib/repository/users'

const organizationIds: string[] = []
const userIds: string[] = []
const cleanups: (() => Promise<void>)[] = []

afterEach(async () => {
  inline.skipped = false
  entitlement.lapsed = false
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
  ownerId: string
  workspaceId: string
  groupId: string
  principal: Principal
}

/** Sim accounts on the organization's verified domain. */
async function seedAccounts(domain: string, total: number): Promise<string[]> {
  const now = new Date()
  const rows = Array.from({ length: total }, () => {
    const id = generateId()
    return {
      id,
      name: 'Mapped group person',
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

/** An organization with SSO, a directory connection, a workspace, and a group mapped to it. */
async function seedDirectory(): Promise<Directory> {
  const organizationId = generateId()
  const domain = `${organizationId.toLowerCase()}.mapped.test`
  organizationIds.push(organizationId)
  await db.insert(organization).values({ id: organizationId, name: 'Mapped', slug: organizationId })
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
    seats: 10_000,
    metadata: { plan: 'enterprise', referenceId: organizationId, seats: 10_000 },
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
  const providerId = `mapped-${generateId()}`
  await db.insert(ssoProvider).values({
    id: generateId(),
    providerId,
    issuer: 'https://idp.mapped.test',
    domain,
    userId: ownerId,
    organizationId,
  })
  const connectionId = generateId()
  await db.insert(scimConnection).values({
    id: connectionId,
    organizationId,
    status: 'active',
    settings: {},
  })
  const workspaceId = generateId()
  await insertWorkspaceFixture(db, {
    id: workspaceId,
    name: 'Mapped',
    ownerId,
    billedAccountUserId: ownerId,
    organizationId,
    workspaceMode: 'organization',
  })
  const principal: Principal = {
    kind: 'scim_connection',
    organizationId,
    connectionId,
    credentialId: generateId(),
    scopes: ['users:write', 'groups:write'],
  }
  const group = await createScimGroup.execute({
    principal,
    input: { group: { displayName: 'Mapped', memberIds: [] } },
  })
  await db.insert(scimGroupMapping).values({
    id: generateId(),
    groupId: group.groupId,
    targetKind: 'workspace',
    workspaceId,
    permissionType: 'write',
  })
  return {
    organizationId,
    connectionId,
    domain,
    providerId,
    ownerId,
    workspaceId,
    groupId: group.groupId,
    principal,
  }
}

interface DirectoryMember {
  userId: string
  scimUserId: string
}

/** Organization members the directory already provisions, written directly to seed quickly. */
async function seedDirectoryMembers(
  directory: Directory,
  total: number
): Promise<DirectoryMember[]> {
  const accounts = await seedAccounts(directory.domain, total)
  const createdAt = new Date()
  const people = accounts.map((userId) => ({ userId, scimUserId: generateId() }))
  for (let start = 0; start < people.length; start += 1_000) {
    const chunk = people.slice(start, start + 1_000)
    await db.insert(member).values(
      chunk.map(({ userId }) => ({
        id: generateId(),
        organizationId: directory.organizationId,
        userId,
        role: 'member',
      }))
    )
    await db.insert(scimUser).values(
      chunk.map(({ userId, scimUserId }) => {
        const attributes = attributesFor(directory, userId)
        return {
          id: scimUserId,
          connectionId: directory.connectionId,
          userId,
          userName: attributes.userName,
          active: true,
          attributes,
          orderKey: buildOrderKey(createdAt, scimUserId),
          createdAt,
          updatedAt: createdAt,
        }
      })
    )
  }
  /** In the order a write projects them. */
  return people.sort((left, right) => (left.scimUserId < right.scimUserId ? -1 : 1))
}

function attributesFor(directory: Directory, userId: string) {
  const email = `${userId.toLowerCase()}@${directory.domain}`
  return {
    userName: email,
    active: true,
    name: { formatted: 'Mapped group person' },
    emails: [{ value: email, primary: true }],
  }
}

/** A directory's full-group PUT. */
function pushGroup(directory: Directory, people: DirectoryMember[]) {
  return replaceScimGroup.execute({
    principal: directory.principal,
    input: {
      groupId: directory.groupId,
      group: { displayName: 'Mapped', memberIds: people.map((person) => person.scimUserId) },
    },
  })
}

function removeFromGroup(directory: Directory, people: DirectoryMember[]) {
  return patchScimGroup.execute({
    principal: directory.principal,
    input: {
      groupId: directory.groupId,
      operations: [
        {
          op: 'remove',
          path: 'members',
          value: people.map((person) => ({ value: person.scimUserId })),
        },
      ],
    },
  })
}

/** Users who hold any access to the mapped workspace, besides its owner. */
async function grantedUsers(directory: Directory): Promise<string[]> {
  const rows = await db
    .select({ userId: permissions.userId })
    .from(permissions)
    .where(
      and(eq(permissions.entityType, 'workspace'), eq(permissions.entityId, directory.workspaceId))
    )
  return rows
    .map((row) => row.userId)
    .filter((userId) => userId !== directory.ownerId)
    .sort()
}

const userIdsOf = (people: DirectoryMember[]) => people.map((person) => person.userId).sort()

/** This directory's deferred projections, as the outbox holds them. */
async function deferredProjections(directory: Directory) {
  return db
    .select({
      id: outboxEvent.id,
      status: outboxEvent.status,
      payload: outboxEvent.payload,
      availableAt: outboxEvent.availableAt,
    })
    .from(outboxEvent)
    .where(
      and(
        eq(outboxEvent.eventType, SCIM_DEFERRED_PROJECTION_EVENT),
        sql`${outboxEvent.payload} ->> 'connectionId' = ${directory.connectionId}`
      )
    )
}

/**
 * Runs what the outbox worker would, until no deferred projection of this directory is left. Each
 * round stands in for a worker tick: whatever wait an event was given has passed by then.
 */
async function drainDeferredProjections(directory: Directory): Promise<void> {
  await expect
    .poll(
      async () => {
        const open = (await deferredProjections(directory)).filter(
          (event) => event.status === 'pending' || event.status === 'processing'
        )
        for (const event of open) {
          await db
            .update(outboxEvent)
            .set({ availableAt: new Date() })
            .where(and(eq(outboxEvent.id, event.id), eq(outboxEvent.status, 'pending')))
          await processOutboxEventById(event.id, scimProjectionOutboxHandlers)
        }
        return open.length
      },
      { timeout: 120_000, interval: 500 }
    )
    .toBe(0)
}

/**
 * Makes every insert into `table` matching `condition` sleep, standing in for the per-person
 * cost of a real projection while it holds its transaction's locks.
 */
async function slowInserts(table: string, condition: string, seconds: number) {
  const name = `mapped_slow_${generateId().replaceAll('-', '_').toLowerCase()}`
  await db.execute(
    sql.raw(`CREATE FUNCTION ${name}() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN PERFORM pg_sleep(${seconds}); RETURN NEW; END $$`)
  )
  await db.execute(
    sql.raw(`CREATE TRIGGER ${name} BEFORE INSERT ON ${table} FOR EACH ROW
      WHEN (${condition}) EXECUTE FUNCTION ${name}()`)
  )
  cleanups.push(async () => {
    await db.execute(sql.raw(`DROP TRIGGER ${name} ON ${table}`))
    await db.execute(sql.raw(`DROP FUNCTION ${name}()`))
  })
}

/** Fails any projection that records a grant for this directory user, until the returned call. */
async function refuseGrantsFor(scimUserId: string): Promise<() => Promise<void>> {
  const name = `mapped_refuse_${generateId().replaceAll('-', '_').toLowerCase()}`
  await db.execute(
    sql.raw(`CREATE FUNCTION ${name}() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'projection refused'; END $$`)
  )
  await db.execute(
    sql.raw(`CREATE TRIGGER ${name} BEFORE INSERT ON scim_projection_grant FOR EACH ROW
      WHEN (NEW.scim_user_id = '${scimUserId}') EXECUTE FUNCTION ${name}()`)
  )
  let dropped = false
  const drop = async () => {
    if (dropped) return
    dropped = true
    await db.execute(sql.raw(`DROP TRIGGER ${name} ON scim_projection_grant`))
    await db.execute(sql.raw(`DROP FUNCTION ${name}()`))
  }
  cleanups.push(drop)
  return drop
}

/** A member who signs in through the organization's SSO provider. */
async function seedSsoMember(directory: Directory): Promise<string> {
  const [userId] = await seedAccounts(directory.domain, 1)
  await db.insert(member).values({
    id: generateId(),
    organizationId: directory.organizationId,
    userId,
    role: 'member',
  })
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

/** Someone invited to the organization, ready to accept. */
async function seedInvitee(directory: Directory) {
  const [userId] = await seedAccounts(directory.domain, 1)
  const invitationId = generateId()
  const token = generateId()
  const email = `${userId.toLowerCase()}@${directory.domain}`
  await db.insert(invitation).values({
    id: invitationId,
    kind: 'organization',
    email,
    inviterId: directory.ownerId,
    organizationId: directory.organizationId,
    role: 'member',
    status: 'pending',
    token,
    expiresAt: new Date(Date.now() + 3_600_000),
  })
  return { userId, userEmail: email, invitationId, token }
}

function rejectionsOf(results: PromiseSettledResult<unknown>[]): unknown[] {
  return results.flatMap((result) => (result.status === 'rejected' ? [result.reason] : []))
}

async function countMembers(organizationId: string): Promise<number> {
  const [row] = await db
    .select({ value: count() })
    .from(member)
    .where(eq(member.organizationId, organizationId))
  return row?.value ?? 0
}

/** Waits until some session is inside `pg_sleep`, so the work started next overlaps its hold. */
async function waitForSleeper() {
  await expect
    .poll(
      async () => {
        const [row] = await db.execute<{ sleeping: number }>(
          sql`SELECT count(*)::int AS sleeping FROM pg_stat_activity
            WHERE wait_event = 'PgSleep' AND datname = current_database()`
        )
        return row?.sleeping ?? 0
      },
      { timeout: 10_000, interval: 20 }
    )
    .toBeGreaterThan(0)
}

/**
 * A create as an identity provider sends it: a 503 for a busy directory pool carries
 * `Retry-After` and is retried, sooner here than the header says. Any other failure, a lock
 * timeout included, is final.
 */
async function provisionAsDirectory(directory: Directory, userId: string) {
  for (;;) {
    try {
      return await provisionScimUser.execute({
        principal: directory.principal,
        input: { attributes: attributesFor(directory, userId) },
      })
    } catch (error) {
      if (!(error instanceof ScimError) || error.status !== 503) throw error
      await sleep(100)
    }
  }
}

/** Fails any revocation of this person's access to the mapped workspace, until the returned call. */
async function refuseRevocationFor(directory: Directory, userId: string) {
  const name = `mapped_keep_${generateId().replaceAll('-', '_').toLowerCase()}`
  await db.execute(
    sql.raw(`CREATE FUNCTION ${name}() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'revocation refused'; END $$`)
  )
  await db.execute(
    sql.raw(`CREATE TRIGGER ${name} BEFORE DELETE ON permissions FOR EACH ROW
      WHEN (OLD.user_id = '${userId}' AND OLD.entity_id = '${directory.workspaceId}')
      EXECUTE FUNCTION ${name}()`)
  )
  let dropped = false
  const drop = async () => {
    if (dropped) return
    dropped = true
    await db.execute(sql.raw(`DROP TRIGGER ${name} ON permissions`))
    await db.execute(sql.raw(`DROP FUNCTION ${name}()`))
  }
  cleanups.push(drop)
  return drop
}

async function setConnectionStatus(directory: Directory, status: string) {
  await db
    .update(scimConnection)
    .set({ status })
    .where(eq(scimConnection.id, directory.connectionId))
}

/**
 * Switches the connection off in the same commit that grants this person the mapped workspace, so
 * every batch after theirs starts with the connection already off.
 */
async function switchOffWithGrantTo(directory: Directory, userId: string) {
  const name = `mapped_switch_off_${generateId().replaceAll('-', '_').toLowerCase()}`
  await db.execute(
    sql.raw(`CREATE FUNCTION ${name}() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        UPDATE scim_connection SET status = 'disabled' WHERE id = '${directory.connectionId}';
        RETURN NEW;
      END $$`)
  )
  await db.execute(
    sql.raw(`CREATE TRIGGER ${name} AFTER INSERT ON permissions FOR EACH ROW
      WHEN (NEW.user_id = '${userId}' AND NEW.entity_id = '${directory.workspaceId}')
      EXECUTE FUNCTION ${name}()`)
  )
  cleanups.push(async () => {
    await db.execute(sql.raw(`DROP TRIGGER ${name} ON permissions`))
    await db.execute(sql.raw(`DROP FUNCTION ${name}()`))
  })
}

/** A group of `total` people, all already granted the mapped workspace. */
async function seedProjectedGroup(directory: Directory, total: number) {
  const people = await seedDirectoryMembers(directory, total)
  await pushGroup(directory, people)
  await drainDeferredProjections(directory)
  expect(await grantedUsers(directory)).toEqual(userIdsOf(people))
  return people
}

/** Every exclusive hold the sampler saw pass a second, with what its holder was doing. */
const longHolds: unknown[] = []

/** What a backend, and every backend it waits on, is running right now. */
async function attribute(pid: number) {
  const describe = async (target: number) => {
    const [row] = await db.execute<Record<string, unknown>>(sql`
      SELECT pid, state, wait_event_type, wait_event, left(query, 400) AS query,
        pg_blocking_pids(pid) AS blockers
      FROM pg_stat_activity WHERE pid = ${target}`)
    return row ?? { pid: target, gone: true }
  }
  const holder = await describe(pid)
  const blockers = Array.isArray(holder.blockers) ? (holder.blockers as number[]) : []
  return { holder, blockers: await Promise.all(blockers.map(describe)) }
}

const HEARTBEAT_MS = 10
/** A gap between heartbeats this long means the event loop was blocked, not only busy. */
const STALL_MS = 50

interface HoldSpan {
  first: number
  last: number
}

/** How long this process's event loop was blocked within a hold: in total, and at a stretch. */
function stallsDuring(heartbeats: number[], hold: HoldSpan) {
  let stalledMs = 0
  let longestStallMs = 0
  for (let index = 1; index < heartbeats.length; index++) {
    const gap = Math.min(heartbeats[index], hold.last) - Math.max(heartbeats[index - 1], hold.first)
    if (gap < STALL_MS) continue
    stalledMs += gap
    longestStallMs = Math.max(longestStallMs, gap)
  }
  return { stalledMs, longestStallMs }
}

/**
 * Samples, every few milliseconds, which transaction holds the organization lock exclusively, and
 * returns each one's hold: from the first sample that saw it to the last, an underestimate by at
 * most one interval. Any hold past a second is attributed in {@link longHolds}, with this process's
 * stalls during it: the projection runs here too, so stalls that fill the hold mean the process was
 * blocked, and few or none that the work was slow.
 */
function sampleExclusiveHolds(organizationId: string) {
  const key = `organization-mutation:${organizationId}`
  const heartbeats = [Date.now()]
  const heartbeat = setInterval(() => heartbeats.push(Date.now()), HEARTBEAT_MS)
  const seen = new Map<string, HoldSpan & { attributed?: boolean }>()
  const attributions: { hold: HoldSpan; details: object }[] = []
  let sampling = true
  const loop = (async () => {
    while (sampling) {
      const rows = await db.execute<{ holder: string; pid: number }>(sql`
        SELECT l.pid || ':' || a.xact_start AS holder, l.pid
        FROM pg_locks l JOIN pg_stat_activity a ON a.pid = l.pid
        WHERE l.locktype = 'advisory' AND l.granted AND l.mode = 'ExclusiveLock'
          AND l.classid::bigint::numeric * 4294967296 + l.objid::bigint::numeric = (
            SELECT CASE WHEN h < 0 THEN h + 18446744073709551616 ELSE h END
            FROM (SELECT hashtextextended(${key}, 0)::numeric AS h) hashed
          )`)
      const now = Date.now()
      for (const { holder, pid } of rows) {
        const span = seen.get(holder)
        if (span) span.last = now
        else seen.set(holder, { first: now, last: now })
        if (span && now - span.first >= 1_000 && !span.attributed) {
          span.attributed = true
          attributions.push({ hold: span, details: await attribute(pid) })
        }
      }
      await sleep(2)
    }
  })()
  const stop = async () => {
    sampling = false
    clearInterval(heartbeat)
    await loop
  }
  /** For a test that failed before stopping it; a sampling error must not end the other cleanups. */
  cleanups.push(() => stop().catch(noop))
  return async () => {
    await stop()
    heartbeats.push(Date.now())
    for (const { hold, details } of attributions) {
      const heldMs = hold.last - hold.first
      longHolds.push({ ...details, heldMs, ...stallsDuring(heartbeats, hold) })
    }
    return [...seen.values()].map((span) => span.last - span.first)
  }
}

describe('a large group mapped to a workspace', () => {
  it('grants nothing in a write whose organization stopped being entitled after it authenticated', async () => {
    const directory = await seedDirectory()
    const people = await seedDirectoryMembers(directory, 3)
    /** Group writes do not check entitlement again before the lock; projection reads it under it. */
    entitlement.lapsed = true

    await pushGroup(directory, people)

    expect(await grantedUsers(directory)).toEqual([])
  })

  it('lets admissions, sign-ins and invitations through while it projects, and converges', async () => {
    const directory = await seedDirectory()
    const people = await seedDirectoryMembers(directory, 2_000)
    const signingIn = await seedSsoMember(directory)
    const joiners = await seedAccounts(directory.domain, 50)
    const invitee = await seedInvitee(directory)
    /** About ten seconds of projection in all, well past the 5s lock timeout in one transaction. */
    await slowInserts('permissions', `NEW.entity_id = '${directory.workspaceId}'`, 0.005)

    const stopSampling = sampleExclusiveHolds(directory.organizationId)
    const push = pushGroup(directory, people)
    await waitForSleeper()
    const results = await Promise.allSettled([
      ...joiners.map((userId) => provisionAsDirectory(directory, userId)),
      admitSsoUser.execute({
        principal: { kind: 'session', userId: signingIn, sessionId: generateId() },
        input: { providerId: directory.providerId },
      }),
      acceptInvitation(invitee),
    ])
    await push

    expect(rejectionsOf(results)).toEqual([])
    expect(results.at(-1)).toMatchObject({ status: 'fulfilled', value: { success: true } })
    /** Owner, everyone in the group, the member signing in, every joiner, and the invitee. */
    expect(await countMembers(directory.organizationId)).toBe(
      1 + people.length + 1 + joiners.length + 1
    )

    await drainDeferredProjections(directory)
    expect(await grantedUsers(directory)).toEqual(userIdsOf(people))
    const holds = (await stopSampling()).sort((left, right) => right - left)
    expect(holds[0], `long holds: ${JSON.stringify(longHolds.splice(0))}`).toBeLessThan(2_000)
  }, 300_000)

  it('leaves no access behind for people removed while the group is still projecting', async () => {
    const directory = await seedDirectory()
    const people = await seedDirectoryMembers(directory, 200)
    await slowInserts('permissions', `NEW.entity_id = '${directory.workspaceId}'`, 0.01)

    const push = pushGroup(directory, people)
    /** One the write projects in its own commit, and one it reaches last. */
    const early = people[0]
    const late = people[people.length - 1]
    await waitForSleeper()
    await removeFromGroup(directory, [early, late])
    expect(await grantedUsers(directory)).not.toContain(early.userId)
    await push
    await drainDeferredProjections(directory)

    const kept = people.filter((person) => person !== early && person !== late)
    expect(await grantedUsers(directory)).toEqual(userIdsOf(kept))
  }, 300_000)

  it('ends access for people dropped from the group in the write’s own commit', async () => {
    const directory = await seedDirectory()
    const dropped = await seedDirectoryMembers(directory, 5)
    await pushGroup(directory, dropped)
    expect(await grantedUsers(directory)).toEqual(userIdsOf(dropped))
    const joining = await seedDirectoryMembers(directory, 100)
    await slowInserts('permissions', `NEW.entity_id = '${directory.workspaceId}'`, 0.01)

    const push = pushGroup(directory, joining)
    /** Once the write has committed and its later batches are granting... */
    await expect
      .poll(async () => (await grantedUsers(directory)).length, { timeout: 60_000, interval: 20 })
      .toBeGreaterThan(PROJECTION_BATCH_SIZE)
    /** ...nobody it dropped holds access, though most of those joining have none yet. */
    const midway = await grantedUsers(directory)
    expect(midway.filter((userId) => userIdsOf(dropped).includes(userId))).toEqual([])
    expect(midway.length).toBeLessThan(joining.length)
    await push
    await drainDeferredProjections(directory)
    expect(await grantedUsers(directory)).toEqual(userIdsOf(joining))
  }, 300_000)

  it('withdraws everyone leaving before it grants anyone joining, across deferred batches', async () => {
    const directory = await seedDirectory()
    const before = await seedProjectedGroup(directory, 100)
    const leaving = before.slice(0, 60)
    const joining = await seedDirectoryMembers(directory, 50)
    await slowInserts('permissions', `NEW.entity_id = '${directory.workspaceId}'`, 0.02)

    const push = pushGroup(directory, [...before.slice(60), ...joining])
    const joiningIds = new Set(userIdsOf(joining))
    let firstGrant: string[] = []
    await expect
      .poll(
        async () => {
          firstGrant = await grantedUsers(directory)
          return firstGrant.some((userId) => joiningIds.has(userId))
        },
        { timeout: 60_000, interval: 5 }
      )
      .toBe(true)
    /** The moment anyone joining holds access, nobody leaving does. */
    expect(firstGrant.filter((userId) => userIdsOf(leaving).includes(userId))).toEqual([])
    await push
    await drainDeferredProjections(directory)
    expect(await grantedUsers(directory)).toEqual(userIdsOf([...before.slice(60), ...joining]))
  }, 300_000)

  it('works its deferred people without leasing them, so a dead request strands nobody', async () => {
    const directory = await seedDirectory()
    const before = await seedProjectedGroup(directory, 60)
    const joining = await seedDirectoryMembers(directory, 60)
    await slowInserts('permissions', `NEW.entity_id = '${directory.workspaceId}'`, 0.01)

    /** While the request works the event, the worker can always claim it. */
    const push = pushGroup(directory, joining)
    const seen = new Set<string>()
    let pushed = false
    push.finally(() => {
      pushed = true
    })
    while (!pushed) {
      for (const event of await deferredProjections(directory)) seen.add(event.status)
      await sleep(20)
    }
    await push
    expect(seen.has('processing')).toBe(false)
    /** A slow request can run out of budget and leave the rest to the worker; settle that event first. */
    await drainDeferredProjections(directory)
    expect(await grantedUsers(directory)).toEqual(userIdsOf(joining))

    /** A request that dies after its commit leaves the event pending, due within a worker tick. */
    inline.skipped = true
    await pushGroup(directory, before)
    const left = (await deferredProjections(directory)).filter(
      (event) => event.status === 'pending'
    )
    expect(left).toHaveLength(1)
    expect(left[0].availableAt.getTime()).toBeLessThanOrEqual(Date.now() + 15_000)
    await drainDeferredProjections(directory)
    expect(await grantedUsers(directory)).toEqual(userIdsOf(before))
  }, 300_000)

  it('withdraws, but never grants, for a connection switched off before its batches ran', async () => {
    const directory = await seedDirectory()
    await seedProjectedGroup(directory, 60)
    const joining = await seedDirectoryMembers(directory, 60)
    inline.skipped = true

    await pushGroup(directory, joining)
    await setConnectionStatus(directory, 'disabled')
    await drainDeferredProjections(directory)

    /** The first batch, people leaving, went with the write; the rest withdrew and granted nothing. */
    expect(await grantedUsers(directory)).toEqual([])
  }, 300_000)

  it('grants nothing in the batches that run after the connection is switched off mid-pass', async () => {
    const directory = await seedDirectory()
    const people = await seedDirectoryMembers(directory, 4 * PROJECTION_BATCH_SIZE)
    const firstDeferred = people[PROJECTION_BATCH_SIZE]
    await switchOffWithGrantTo(directory, firstDeferred.userId)
    inline.skipped = true

    await pushGroup(directory, people)
    await drainDeferredProjections(directory)

    const granted = await grantedUsers(directory)
    expect(granted).toEqual(
      expect.arrayContaining(userIdsOf(people.slice(0, PROJECTION_BATCH_SIZE + 1)))
    )
    const later = new Set(userIdsOf(people.slice(2 * PROJECTION_BATCH_SIZE)))
    expect(granted.filter((userId) => later.has(userId))).toEqual([])
  }, 300_000)

  it('reports and finally withdraws a person whose removal keeps failing, after the connection is switched off', async () => {
    const directory = await seedDirectory()
    const people = await seedProjectedGroup(directory, 100)
    /** Leaving in a deferred batch, after the write's own commit. */
    const stuck = people[60]
    const allowRevocation = await refuseRevocationFor(directory, stuck.userId)

    await pushGroup(directory, [])

    expect(await grantedUsers(directory)).toEqual([stuck.userId])
    const [left] = (await deferredProjections(directory)).filter(
      (event) => event.status === 'pending'
    )
    expect(left).toMatchObject({ payload: { failedLosing: [stuck.scimUserId], failedGaining: [] } })

    /** Its retries run out, and the directory is switched off before anyone notices. */
    await db
      .update(outboxEvent)
      .set({ status: 'dead_letter', processedAt: new Date(), lastError: 'revocation refused' })
      .where(eq(outboxEvent.id, left.id))
    await setConnectionStatus(directory, 'disabled')
    await allowRevocation()
    await db
      .update(scimConnection)
      .set({ reconciledAt: new Date() })
      .where(eq(scimConnection.id, directory.connectionId))

    const sweep = await runScimReconcileSweep()
    expect(sweep.deadLetters).toEqual({ requeued: 1 })
    await drainDeferredProjections(directory)

    expect(await grantedUsers(directory)).toEqual([])
    const [resolved] = (await deferredProjections(directory)).filter(
      (event) => event.id === left.id
    )
    expect(resolved.status).toBe('completed')
  }, 300_000)

  it('ends everyone’s access when the group is deleted, removals first', async () => {
    const directory = await seedDirectory()
    const people = await seedDirectoryMembers(directory, 60)
    await pushGroup(directory, people)
    await drainDeferredProjections(directory)
    expect(await grantedUsers(directory)).toEqual(userIdsOf(people))

    await deleteScimGroup.execute({
      principal: directory.principal,
      input: { groupId: directory.groupId },
    })
    await drainDeferredProjections(directory)

    expect(await grantedUsers(directory)).toEqual([])
  }, 300_000)

  it('projects everyone else when one person keeps failing, and the next reconcile converges', async () => {
    const directory = await seedDirectory()
    const people = await seedDirectoryMembers(directory, 200)
    /** Inside the fourth batch after the one the write projects itself. */
    const failing = people[4 * PROJECTION_BATCH_SIZE + 3]
    const allowGrants = await refuseGrantsFor(failing.scimUserId)

    await pushGroup(directory, people)

    const [{ value: members }] = await db
      .select({ value: count() })
      .from(scimGroupMember)
      .where(eq(scimGroupMember.groupId, directory.groupId))
    expect(members).toBe(people.length)
    expect(await grantedUsers(directory)).toEqual(
      userIdsOf(people.filter((person) => person !== failing))
    )
    /** Left pending for the outbox to retry the person who failed. */
    const [left] = await deferredProjections(directory)
    expect(left).toMatchObject({
      status: 'pending',
      payload: { failedGaining: [failing.scimUserId], failedLosing: [] },
    })

    await allowGrants()
    const report = await reconcileConnection({
      id: directory.connectionId,
      organizationId: directory.organizationId,
    })
    expect(report).toMatchObject({ reconciledUsers: people.length, grantsAdded: 1 })
    expect(await grantedUsers(directory)).toEqual(userIdsOf(people))
    /** The outbox retry that follows finds nothing left to do. */
    await drainDeferredProjections(directory)
    expect(await grantedUsers(directory)).toEqual(userIdsOf(people))
  }, 300_000)
})

describe('directory user updates during an import', () => {
  it('waits out an ownership transfer before suspending, and refuses the new owner', async () => {
    const directory = await seedDirectory()
    const [successor] = await seedDirectoryMembers(directory, 1)
    let transferring!: () => void
    const transferStarted = new Promise<void>((resolve) => {
      transferring = resolve
    })
    /** An organization-wide change: holds the lock exclusively while the owner moves. */
    const transfer = db.transaction(async (tx) => {
      await acquireOrganizationMutationLock(tx, directory.organizationId)
      await tx
        .update(member)
        .set({ role: 'admin' })
        .where(
          and(
            eq(member.organizationId, directory.organizationId),
            eq(member.userId, directory.ownerId)
          )
        )
      await tx
        .update(member)
        .set({ role: 'owner' })
        .where(
          and(
            eq(member.organizationId, directory.organizationId),
            eq(member.userId, successor.userId)
          )
        )
      transferring()
      await sleep(1_500)
    })
    await transferStarted

    const deactivation = patchScimUser.execute({
      principal: directory.principal,
      input: {
        scimUserId: successor.scimUserId,
        operations: [{ op: 'replace', path: 'active', value: false }],
      },
    })
    await transfer

    await expect(deactivation).rejects.toMatchObject({ code: 'conflict' })
    const [account] = await db
      .select({ suspendedAt: user.suspendedAt })
      .from(user)
      .where(eq(user.id, successor.userId))
    expect(account.suspendedAt).toBeNull()
  }, 60_000)

  it('deactivates and renames people while another admission holds the organization lock', async () => {
    const directory = await seedDirectory()
    const [deactivated, renamed] = await seedDirectoryMembers(directory, 2)
    const [joiner] = await seedAccounts(directory.domain, 1)
    /** An admission that holds the organization lock shared for longer than the 5s lock timeout. */
    await slowInserts('member', `NEW.user_id = '${joiner}'`, 8)
    const held = provisionScimUser.execute({
      principal: directory.principal,
      input: { attributes: attributesFor(directory, joiner) },
    })
    await waitForSleeper()

    const results = await Promise.allSettled([
      patchScimUser.execute({
        principal: directory.principal,
        input: {
          scimUserId: deactivated.scimUserId,
          operations: [{ op: 'replace', path: 'active', value: false }],
        },
      }),
      replaceScimUser.execute({
        principal: directory.principal,
        input: {
          scimUserId: renamed.scimUserId,
          attributes: {
            ...attributesFor(directory, renamed.userId),
            name: { formatted: 'Renamed person' },
          },
        },
      }),
    ])
    await held

    expect(rejectionsOf(results)).toEqual([])
    const accounts = await db
      .select({ id: user.id, name: user.name, suspendedAt: user.suspendedAt })
      .from(user)
      .where(inArray(user.id, [deactivated.userId, renamed.userId]))
    expect(accounts.find((row) => row.id === deactivated.userId)?.suspendedAt).not.toBeNull()
    expect(accounts.find((row) => row.id === renamed.userId)?.name).toBe('Renamed person')
  }, 120_000)
})

describe('the scheduled reconcile of a settled directory', () => {
  it('withdraws drift, and grants nothing, for a connection switched off', async () => {
    const directory = await seedDirectory()
    const people = await seedProjectedGroup(directory, 3)
    const removed = people[1]
    const [unprojected] = await seedDirectoryMembers(directory, 1)
    /** Membership moved, but its projection never ran. */
    await db
      .delete(scimGroupMember)
      .where(
        and(
          eq(scimGroupMember.groupId, directory.groupId),
          eq(scimGroupMember.scimUserId, removed.scimUserId)
        )
      )
    await db.insert(scimGroupMember).values({
      id: generateId(),
      groupId: directory.groupId,
      scimUserId: unprojected.scimUserId,
    })
    await setConnectionStatus(directory, 'disabled')

    const sweep = await runScimReconcileSweep()

    expect(sweep).toMatchObject({ grantsAdded: 0, grantsRemoved: 1 })
    expect(await grantedUsers(directory)).toEqual(
      userIdsOf(people.filter((person) => person !== removed))
    )
  }, 120_000)

  it('takes the organization lock only for people whose access drifted', async () => {
    const directory = await seedDirectory()
    /** More than one reconcile page, so the quiet pass is checked across pages. */
    const people = await seedDirectoryMembers(directory, 250)
    await pushGroup(directory, people)
    await drainDeferredProjections(directory)
    const reconcile = async () => {
      await db
        .update(scimConnection)
        .set({ reconciledAt: null })
        .where(eq(scimConnection.id, directory.connectionId))
      lockingTransactions.clear()
      const report = await reconcileConnection({
        id: directory.connectionId,
        organizationId: directory.organizationId,
      })
      return { report, lockingTransactions: lockingTransactions.size }
    }

    const quiet = await reconcile()
    expect(quiet.report).toMatchObject({ reconciledUsers: people.length, grantsAdded: 0 })
    expect(quiet.lockingTransactions).toBe(0)

    /** Someone's access removed by hand; the pass must still find and repair it. */
    const drifted = people[people.length - 1]
    await db
      .delete(permissions)
      .where(
        and(eq(permissions.userId, drifted.userId), eq(permissions.entityId, directory.workspaceId))
      )
    const repair = await reconcile()
    expect(repair.report).toMatchObject({ grantsAdded: 1 })
    expect(repair.lockingTransactions).toBe(1)
    expect(await grantedUsers(directory)).toEqual(userIdsOf(people))
  }, 120_000)
})

describe('the backstops', () => {
  it('recovers a dead-lettered projection past a person who keeps failing, losers first', async () => {
    const directory = await seedDirectory()
    const people = await seedProjectedGroup(directory, 100)
    const stuck = people[50]
    await refuseRevocationFor(directory, stuck.userId)
    inline.skipped = true

    await pushGroup(directory, [])
    const [event] = (await deferredProjections(directory)).filter(
      (candidate) => candidate.status === 'pending'
    )
    /** Its retries ran out before any of them got through. */
    await db
      .update(outboxEvent)
      .set({ status: 'dead_letter', processedAt: new Date(), attempts: 10 })
      .where(eq(outboxEvent.id, event.id))
    await db
      .update(scimConnection)
      .set({ reconciledAt: new Date() })
      .where(eq(scimConnection.id, directory.connectionId))

    const sweep = await runScimReconcileSweep()
    expect(sweep.deadLetters).toEqual({ requeued: 1 })
    /** The worker's next tick. */
    await processOutboxEventById(event.id, scimProjectionOutboxHandlers)

    expect(await grantedUsers(directory)).toEqual([stuck.userId])
    const [requeued] = (await deferredProjections(directory)).filter(
      (candidate) => candidate.id === event.id
    )
    expect(requeued).toMatchObject({
      status: 'pending',
      payload: { scimUserIds: [stuck.scimUserId], losing: 1 },
    })
  }, 120_000)
})

describe('a bounded deferred batch', () => {
  it('commits everyone before a person whose own lock is held elsewhere, within its bound', async () => {
    const directory = await seedDirectory()
    const people = await seedDirectoryMembers(directory, 60)
    inline.skipped = true
    await pushGroup(directory, people)
    const deferred = people.slice(PROJECTION_BATCH_SIZE)
    const blocked = deferred[5]
    const joiners = await seedAccounts(directory.domain, 10)

    /** A billing transaction elsewhere holds the person's billing identity for five seconds. */
    let locked!: () => void
    const holding = new Promise<void>((resolve) => {
      locked = resolve
    })
    const holder = db.transaction(async (tx) => {
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(hashtextextended(${`user-billing-identity:${blocked.userId}`}, 0))`
      )
      locked()
      await sleep(5_000)
    })
    await holding

    const startedAt = Date.now()
    let batchMs = 0
    const [batch, ...admissions] = await Promise.allSettled([
      reconcileUsersProjectionWithin({
        connectionId: directory.connectionId,
        organizationId: directory.organizationId,
        scimUserIds: deferred.map((person) => person.scimUserId),
        maxHoldMs: 2_000,
      }).finally(() => {
        batchMs = Date.now() - startedAt
      }),
      ...joiners.map((userId) => provisionAsDirectory(directory, userId)),
    ])
    await holder

    expect(batch).toEqual({
      status: 'fulfilled',
      value: { projected: 5, failed: blocked.scimUserId, failedOnLockWait: true },
    })
    expect(batchMs).toBeLessThan(1_500)
    expect(rejectionsOf(admissions)).toEqual([])
    expect(await grantedUsers(directory)).toEqual(
      userIdsOf([...people.slice(0, PROJECTION_BATCH_SIZE), ...deferred.slice(0, 5)])
    )
  }, 120_000)

  it('keeps everyone before a person who fails, with no redo a person at a time', async () => {
    const directory = await seedDirectory()
    const people = await seedDirectoryMembers(directory, 60)
    const failing = people[PROJECTION_BATCH_SIZE + 5]
    await refuseGrantsFor(failing.scimUserId)
    inline.skipped = true
    await pushGroup(directory, people)
    const [event] = (await deferredProjections(directory)).filter(
      (candidate) => candidate.status === 'pending'
    )
    await db
      .update(outboxEvent)
      .set({ availableAt: new Date() })
      .where(eq(outboxEvent.id, event.id))

    lockingTransactions.clear()
    await processOutboxEventById(event.id, scimProjectionOutboxHandlers)

    expect(await grantedUsers(directory)).toEqual(
      userIdsOf(people.filter((person) => person !== failing))
    )
    /** A few bounded batches, and the one retry of the person who failed: never one per person. */
    expect(lockingTransactions.size).toBeLessThan(10)
  }, 120_000)
})

describe('a bounded person’s lock waits', () => {
  it('treats an unlimited wait asked for under a cap as the cap', async () => {
    const settings = await db.transaction(async (tx) => {
      const read = async () => {
        const [row] = await tx.execute<{ value: string }>(
          sql`SELECT current_setting('lock_timeout') AS value`
        )
        return row?.value
      }
      await setLockTimeout(tx, 0)
      const uncapped = await read()
      await capLockTimeout(tx, 300)
      await setLockTimeout(tx, 0)
      const capped = await read()
      await setLockTimeout(tx, 5_000)
      return { uncapped, capped, raised: await read() }
    })
    expect(settings).toEqual({ uncapped: '0', capped: '300ms', raised: '300ms' })
  })

  it('stay within the bound even after a helper re-takes the organization’s locks', async () => {
    const directory = await seedDirectory()
    await db.insert(scimGroupMapping).values({
      id: generateId(),
      groupId: directory.groupId,
      targetKind: 'org_role',
      role: 'admin',
    })
    const [promoted] = await seedDirectoryMembers(directory, 1)
    await db.insert(scimGroupMember).values({
      id: generateId(),
      groupId: directory.groupId,
      scimUserId: promoted.scimUserId,
    })

    /**
     * Another transaction holds the member row the promotion updates. The role change re-takes the
     * organization and user locks first, which once reset the wait to five seconds.
     */
    let locked!: () => void
    const holding = new Promise<void>((resolve) => {
      locked = resolve
    })
    const holder = db.transaction(async (tx) => {
      await tx
        .select({ id: member.id })
        .from(member)
        .where(
          and(
            eq(member.organizationId, directory.organizationId),
            eq(member.userId, promoted.userId)
          )
        )
        .for('update')
      locked()
      await sleep(3_000)
    })
    await holding

    const startedAt = Date.now()
    const batch = await reconcileUsersProjectionWithin({
      connectionId: directory.connectionId,
      organizationId: directory.organizationId,
      scimUserIds: [promoted.scimUserId],
      maxHoldMs: 2_000,
    })
    const batchMs = Date.now() - startedAt
    await holder

    expect(batch).toEqual({ projected: 0, failed: promoted.scimUserId, failedOnLockWait: true })
    expect(batchMs).toBeLessThan(1_000)
  }, 60_000)
})
