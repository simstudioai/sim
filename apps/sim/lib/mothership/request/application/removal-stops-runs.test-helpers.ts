/**
 * Deleting a chat, an account or a workspace, or removing someone's access, stops the runs it
 * leaves without an owner, against real PostgreSQL and Redis through the production deletion
 * paths and the worker's run-control read. A local HTTP server stands in for the worker and
 * records each Stop pushed to it.
 */
import type { Server } from 'node:http'
import type { Principal } from '@sim/auth/principal'
import { db } from '@sim/db'
import {
  copilotChats,
  copilotOrganizationRequestStops,
  copilotRequestStops,
  copilotRuns,
  member,
  organization,
  permissions,
  scimConnection,
  scimGroupMapping,
  user,
  workspace,
} from '@sim/db/schema'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { createDeferred } from '@sim/testing/helpers/deferred'
import { generateId } from '@sim/utils/id'
import { and, eq, inArray, sql } from 'drizzle-orm'
import { afterAll, beforeEach, expect } from 'vitest'
import { closeRedisConnection } from '@/lib/core/config/redis'
import type { DbTransaction } from '@/lib/db/types'
import { SIM_TOOL_EXECUTION_VERSION } from '@/lib/mothership/async-runs/lifecycle'
import { createRunSegment } from '@/lib/mothership/async-runs/repository'
import { chatPubSub } from '@/lib/mothership/chat-status'
import { executeSimControl } from '@/lib/mothership/transport/control'
import { replaceScimGroup } from '@/ee/scim/lib/application/groups/manage-groups'
import { reconcileUsersProjectionInBatches } from '@/ee/scim/lib/projection/reconcile-user'
import { insertScimGroup } from '@/ee/scim/lib/repository/groups'
import { insertScimUser } from '@/ee/scim/lib/repository/users'

/** The local server each test file starts in `vi.hoisted` to stand in for the worker. */
interface StubWorker {
  stops: string[]
  /** Streams whose Stop the worker cannot take, as during an outage. */
  unreachable: Set<string>
  server: Server
}

/** The Stops received by the worker of the test file that called `useRemovalSuite`. */
let workerStops: string[] = []

const userIds: string[] = []
const workspaceIds: string[] = []
/** Organizations teardown deletes; tests push any organization they create themselves. */
export const organizationIds: string[] = []

/** A seeded run's ids and the workspace or organization scope its chat is in. */
export interface SeededRun {
  userId: string
  chatId: string
  streamId: string
  runId: string
  workspaceId?: string
  organizationId?: string
}

/**
 * Inserts a user that teardown deletes, with their runs, chats, permissions, and memberships;
 * returns the id.
 */
export async function seedUser() {
  const id = generateId()
  userIds.push(id)
  const now = new Date()
  await db.insert(user).values({
    id,
    name: 'Run removal fixture',
    email: `${id}@run-removal.test`,
    emailVerified: true,
    createdAt: now,
    updatedAt: now,
  })
  return id
}

/** A workspace its owner pays for, with each listed member granted access. */
export async function seedWorkspace(
  ownerId: string,
  members: string[] = [],
  { id = generateId(), forkedFromWorkspaceId }: { id?: string; forkedFromWorkspaceId?: string } = {}
) {
  workspaceIds.push(id)
  await insertWorkspaceFixture(db, {
    id,
    name: 'Run removal fixture',
    ownerId,
    billedAccountUserId: ownerId,
    forkedFromWorkspaceId,
  })
  await db.insert(permissions).values(
    [ownerId, ...members].map((userId) => ({
      id: generateId(),
      userId,
      entityType: 'workspace',
      entityId: id,
      permissionType: userId === ownerId ? ('admin' as const) : ('write' as const),
    }))
  )
  return id
}

/** An organization its owner runs, with one workspace of its own. */
export async function seedOrganization(ownerId: string) {
  const organizationId = generateId()
  organizationIds.push(organizationId)
  await db
    .insert(organization)
    .values({ id: organizationId, name: 'Run removal fixture', slug: organizationId })
  await db
    .insert(member)
    .values({ id: generateId(), organizationId, userId: ownerId, role: 'owner' })
  const workspaceId = generateId()
  workspaceIds.push(workspaceId)
  await insertWorkspaceFixture(db, {
    id: workspaceId,
    name: 'Run removal fixture',
    ownerId,
    billedAccountUserId: ownerId,
    organizationId,
  })
  return { organizationId, workspaceId }
}

/** Grants `userId` write access to the workspace. */
export async function grantWrite(userId: string, workspaceId: string) {
  await db.insert(permissions).values({
    id: generateId(),
    userId,
    entityType: 'workspace',
    entityId: workspaceId,
    permissionType: 'write',
  })
}

/** A Chat run its controller is still driving, in a chat of its own. */
export async function seedRun(
  owner: { userId: string } & ({ workspaceId: string } | { organizationId: string }),
  type: 'mothership' | 'copilot' = 'mothership'
): Promise<SeededRun> {
  const chatId = generateId()
  const streamId = generateId()
  testStreams.add(streamId)
  const runId = generateId()
  const scope =
    'workspaceId' in owner
      ? { workspaceId: owner.workspaceId }
      : { organizationId: owner.organizationId }
  await db.insert(copilotChats).values({
    id: chatId,
    userId: owner.userId,
    type,
    conversationId: streamId,
    ...scope,
  })
  await db.insert(copilotRuns).values({
    id: runId,
    executionId: generateId(),
    chatId,
    userId: owner.userId,
    streamId,
    status: 'active',
    toolExecutionVersion: SIM_TOOL_EXECUTION_VERSION,
    requestContext: { requestId: generateId(), controllerToken: `${streamId}\n${generateId()}` },
    ...scope,
  })
  return { userId: owner.userId, chatId, streamId, runId, ...scope }
}

/** A chat with no run yet, as a task wake, inbox email, API or Slack turn finds it. */
export async function seedChat(userId: string, workspaceId: string) {
  const chatId = generateId()
  await db.insert(copilotChats).values({ id: chatId, userId, workspaceId, type: 'mothership' })
  return chatId
}

/** Admits a headless turn's run the way those surfaces do, without the chat view's admission. */
export async function admitHeadlessRun(userId: string, chatId: string, workspaceId: string) {
  const streamId = generateId()
  testStreams.add(streamId)
  const run = await createRunSegment({
    id: generateId(),
    executionId: generateId(),
    chatId,
    userId,
    workspaceId,
    streamId,
    requestContext: { source: 'headless_lifecycle' },
  })
  return { run, seeded: { userId, chatId, streamId, runId: run.id, workspaceId } }
}

/** When the run stopped admitting tool calls, or null while it still admits them. */
export async function toolAdmissionClosedAt(run: SeededRun) {
  const [row] = await db
    .select({ closedAt: copilotRuns.toolAdmissionClosedAt })
    .from(copilotRuns)
    .where(eq(copilotRuns.id, run.runId))
  return row?.closedAt ?? null
}

/** What the worker's heartbeat reads, through the outbound control transport. */
export async function runControl(run: SeededRun) {
  const result = await executeSimControl({
    id: generateId(),
    expiresAt: Date.now() + 15_000,
    scope: {
      userId: run.userId,
      chatId: run.chatId,
      ...(run.workspaceId ? { workspaceId: run.workspaceId } : {}),
      ...(run.organizationId ? { organizationId: run.organizationId } : {}),
    },
    operation: { kind: 'run_control', input: { chatId: run.chatId, streamId: run.streamId } },
  })
  return { status: result.status, body: JSON.parse(result.body) }
}

/**
 * Whether a Stop row exists for the run's stream, in the organization or user stop table by the
 * run's scope.
 */
export async function hasStop(run: SeededRun) {
  const table = run.organizationId ? copilotOrganizationRequestStops : copilotRequestStops
  const rows = await db
    .select({ streamId: table.streamId })
    .from(table)
    .where(and(eq(table.userId, run.userId), eq(table.streamId, run.streamId)))
  return rows.length > 0
}

/** This test's streams: a removal's delivery runs after it returns, and can outlive its test. */
export const testStreams = new Set<string>()

/** The Stops the worker received for this test's runs. */
export const pushedStops = () => workerStops.filter((streamId) => testStreams.has(streamId)).sort()

/** The backend queued on a lock behind any of these, once one is. */
export async function lockWaiterBehind(...blockers: number[]) {
  const pids = sql`ARRAY[${sql.join(
    blockers.map((pid) => sql`${pid}::int`),
    sql`, `
  )}]`
  let waiter: number | undefined
  await expect
    .poll(
      async () => {
        const [row] = await db.execute<{ pid: number }>(sql`
          SELECT pid FROM pg_stat_activity WHERE datname = current_database()
            AND wait_event_type = 'Lock' AND pid <> ALL(${pids})
            AND pg_blocking_pids(pid) && ${pids} LIMIT 1
        `)
        waiter = row?.pid
        return waiter
      },
      { interval: 5, timeout: 5000 }
    )
    .toBeDefined()
  return waiter as number
}

/** Holds the locks `hold` takes while `run` queues work behind them, then commits. */
export async function whileHoldingLock<T>(
  hold: (tx: DbTransaction) => Promise<unknown>,
  run: (holder: number) => Promise<T>
): Promise<T> {
  const locked = createDeferred<number>()
  const release = createDeferred<void>()
  const holding = db.transaction(async (tx) => {
    await hold(tx)
    const [backend] = await tx.execute<{ pid: number }>(sql`SELECT pg_backend_pid() AS pid`)
    locked.resolve(backend.pid)
    await release.promise
  })
  holding.catch(locked.reject)
  const holder = await locked.promise
  try {
    return await run(holder)
  } finally {
    release.resolve()
    await holding
  }
}

/** Holds the chat row locked while `run` queues work behind it, then commits. */
export const whileHolding = <T>(chatId: string, run: (holder: number) => Promise<T>) =>
  whileHoldingLock(holdChat(chatId), run)

export const holdChat = (chatId: string) => (tx: DbTransaction) =>
  tx
    .select({ id: copilotChats.id })
    .from(copilotChats)
    .where(eq(copilotChats.id, chatId))
    .for('update')

type DirectoryTarget = { workspaceId: string } | { role: 'admin' }

/** Points the group's only mapping at `target`, as an administrator's mapping edit does. */
async function mapGroup(groupId: string, target: DirectoryTarget) {
  await db.delete(scimGroupMapping).where(eq(scimGroupMapping.groupId, groupId))
  await db.insert(scimGroupMapping).values({
    id: generateId(),
    groupId,
    ...('workspaceId' in target
      ? {
          targetKind: 'workspace',
          workspaceId: target.workspaceId,
          permissionType: 'write' as const,
        }
      : { targetKind: 'org_role', role: target.role }),
  })
}

/** A directory connection for the organization, with one group mapped to `target`. */
export async function seedDirectory(organizationId: string, target: DirectoryTarget) {
  const connectionId = generateId()
  await db.insert(scimConnection).values({ id: connectionId, organizationId })
  const group = await insertScimGroup(db, { connectionId, displayName: generateId() })
  await mapGroup(group.id, target)
  const principal: Principal = {
    kind: 'scim_connection',
    organizationId,
    connectionId,
    credentialId: generateId(),
    scopes: ['groups:write', 'users:write'],
  }
  /** Sets the group's members, as a directory's full-group PUT does. */
  const setGroupMembers = (memberIds: string[]) =>
    replaceScimGroup.execute({
      principal,
      input: { groupId: group.id, group: { displayName: group.displayName, memberIds } },
    })
  /** Re-projects these users in bounded transactions, as the scheduled pass and mapping edits do. */
  const reconcile = (scimUserIds: string[]) =>
    reconcileUsersProjectionInBatches({ connectionId, organizationId, scimUserIds })
  return {
    connectionId,
    principal,
    groupId: group.id,
    setGroupMembers,
    reconcile,
    remap: (next: DirectoryTarget) => mapGroup(group.id, next),
  }
}

/** An organization member the directory provisions, returning their directory user id. */
export async function seedDirectoryMember(connectionId: string, organizationId: string) {
  const userId = await seedUser()
  await db.insert(member).values({ id: generateId(), organizationId, userId, role: 'member' })
  const { id } = await insertScimUser(db, {
    connectionId,
    userId,
    attributes: {
      userName: `${userId}@run-removal.test`,
      active: true,
      name: { formatted: 'Run removal fixture' },
      emails: [{ value: `${userId}@run-removal.test`, primary: true }],
    },
    active: true,
  })
  return { userId, scimUserId: id }
}

/** The run-control answer for a stopped run. */
export const STOPPED = { status: 200, body: { stopped: true } }
/** The run-control answer for a run still allowed to continue. */
export const LIVE = { status: 200, body: { stopped: false } }

/** Registers the suite's per-test reset and its cleanup; call inside the suite's `describe`. */
export function useRemovalSuite(worker: Omit<StubWorker, 'server'>) {
  workerStops = worker.stops
  beforeEach(() => {
    testStreams.clear()
    worker.unreachable.clear()
  })

  afterAll(async () => {
    if (userIds.length) {
      await db.delete(copilotRuns).where(inArray(copilotRuns.userId, userIds))
      await db.delete(copilotChats).where(inArray(copilotChats.userId, userIds))
      await db.delete(permissions).where(inArray(permissions.userId, userIds))
      await db.delete(member).where(inArray(member.userId, userIds))
    }
    if (workspaceIds.length) await deleteWorkspaceFixture(db, inArray(workspace.id, workspaceIds))
    if (organizationIds.length)
      await db.delete(organization).where(inArray(organization.id, organizationIds))
    if (userIds.length) await db.delete(user).where(inArray(user.id, userIds))
    chatPubSub.dispose()
    await closeRedisConnection()
  })
}

/** Closes the stand-in worker and restores the env it replaced. */
export async function releaseWorker(
  worker: StubWorker,
  inheritedEnv: Record<string, string | undefined>
) {
  await new Promise<void>((resolve) => worker.server.close(() => resolve()))
  for (const [key, value] of Object.entries(inheritedEnv)) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
}
