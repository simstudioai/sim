/** Directory group removals and suspensions stop the runs they leave without access. */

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

import { db } from '@sim/db'
import { idempotencyKey, permissions } from '@sim/db/schema'
import { createSessionPrincipal } from '@sim/testing/factories/principal.factory'
import { generateId } from '@sim/utils/id'
import { and, eq, sql } from 'drizzle-orm'
import { admitChatTurn } from '@/lib/mothership/chat/application/admit-turn'
import {
  admitHeadlessRun,
  hasStop,
  LIVE,
  lockWaiterBehind,
  pushedStops,
  releaseWorker,
  runControl,
  STOPPED,
  seedChat,
  seedDirectory,
  seedDirectoryMember,
  seedOrganization,
  seedRun,
  seedUser,
  testStreams,
  toolAdmissionClosedAt,
  useRemovalSuite,
  whileHolding,
} from '@/lib/mothership/request/application/removal-stops-runs.test-helpers'
import {
  acquirePendingChatStream,
  getLocalChatStreamLease,
  releasePendingChatStream,
} from '@/lib/mothership/request/session/abort'
import { patchScimUser } from '@/ee/scim/lib/application/users/update-user'

/** Runs whether or not the suite does, so a skipped suite never leaks the worker or env. */
afterAll(() => releaseWorker(worker, inheritedEnv))

describe('removing a run’s chat, owner or access stops the run', () => {
  useRemovalSuite(worker)

  it('pushes Stop for a directory group removal once its transaction commits', async () => {
    const ownerId = await seedUser()
    const { organizationId, workspaceId } = await seedOrganization(ownerId)
    const directory = await seedDirectory(organizationId, { workspaceId })
    const removed = await seedDirectoryMember(directory.connectionId, organizationId)
    await directory.setGroupMembers([removed.scimUserId])
    const run = await seedRun({ userId: removed.userId, workspaceId })
    const ownerRun = await seedRun({ userId: ownerId, workspaceId })

    await directory.setGroupMembers([])

    await expect.poll(pushedStops).toEqual([run.streamId])
    expect(await runControl(run)).toEqual(STOPPED)
    expect(await runControl(ownerRun)).toEqual(LIVE)
  })

  it('keeps directory-deactivated runs stopped after reactivation without withdrawing grants', async () => {
    const ownerId = await seedUser()
    const { organizationId, workspaceId } = await seedOrganization(ownerId)
    const directory = await seedDirectory(organizationId, { workspaceId })
    const suspended = await seedDirectoryMember(directory.connectionId, organizationId)
    await directory.setGroupMembers([suspended.scimUserId])
    const workspaceRun = await seedRun({ userId: suspended.userId, workspaceId })
    const assistantRun = await seedRun({ userId: suspended.userId, organizationId })
    const ownerRun = await seedRun({ userId: ownerId, workspaceId })

    for (const active of [false, true]) {
      await patchScimUser.execute({
        principal: directory.principal,
        input: {
          scimUserId: suspended.scimUserId,
          operations: [{ op: 'replace', path: 'active', value: active }],
        },
      })
    }

    expect(await hasStop(workspaceRun)).toBe(true)
    expect(await hasStop(assistantRun)).toBe(true)
    expect(await runControl(workspaceRun)).toEqual(STOPPED)
    expect(await runControl(assistantRun)).toEqual(STOPPED)
    await expect.poll(pushedStops).toEqual([workspaceRun.streamId, assistantRun.streamId].sort())
    expect(await runControl(ownerRun)).toEqual(LIVE)
    expect(
      await db
        .select({ permission: permissions.permissionType })
        .from(permissions)
        .where(and(eq(permissions.userId, suspended.userId), eq(permissions.entityId, workspaceId)))
    ).toEqual([{ permission: 'write' }])
    const freshRun = await seedRun({ userId: suspended.userId, workspaceId })
    expect(await runControl(freshRun)).toEqual(LIVE)
  })

  it.each(['interactive', 'headless'] as const)(
    'stops a concurrent %s admission when directory suspension races its insert',
    async (kind) => {
      const ownerId = await seedUser()
      const { organizationId, workspaceId } = await seedOrganization(ownerId)
      const directory = await seedDirectory(organizationId, { workspaceId })
      const suspended = await seedDirectoryMember(directory.connectionId, organizationId)
      await directory.setGroupMembers([suspended.scimUserId])
      const chatId = await seedChat(suspended.userId, workspaceId)
      const setActive = (active: boolean) =>
        patchScimUser.execute({
          principal: directory.principal,
          input: {
            scimUserId: suspended.scimUserId,
            operations: [{ op: 'replace', path: 'active', value: active }],
          },
        })
      const admit = async () => {
        if (kind === 'headless') {
          return (await admitHeadlessRun(suspended.userId, chatId, workspaceId)).seeded
        }
        const streamId = generateId()
        const runId = generateId()
        testStreams.add(streamId)
        const sendClaim = { normalizedKey: `run-removal:${generateId()}`, claimToken: generateId() }
        await db
          .insert(idempotencyKey)
          .values({ key: sendClaim.normalizedKey, result: { claimToken: sendClaim.claimToken } })
        expect(await acquirePendingChatStream(chatId, streamId, 0)).toBe(true)
        const lease = getLocalChatStreamLease(chatId, streamId)
        if (!lease) throw new Error('The admission needs its chat lease')
        const content = 'Summarize the quarter'
        try {
          await admitChatTurn.execute({
            principal: createSessionPrincipal({
              userId: suspended.userId,
              sessionId: generateId(),
            }),
            input: {
              chatId,
              runId,
              executionId: generateId(),
              requestId: generateId(),
              message: { id: streamId, content },
              recovery: {
                kind: 'interactive_stream',
                workerRoute: '/api/mothership',
                clientToolPickupExpected: false,
                request: {
                  userId: suspended.userId,
                  chatId,
                  messageId: streamId,
                  workspaceId,
                  message: content,
                },
              },
              lease,
              sendClaim,
              notifyWorkspaceStatus: false,
            },
          })
        } finally {
          await releasePendingChatStream(chatId, streamId, lease)
        }
        return { userId: suspended.userId, chatId, streamId, runId, workspaceId }
      }

      const pending = await whileHolding(chatId, async (holder) => {
        const admission = admit()
        const admitting = await lockWaiterBehind(holder)
        let settled = false
        const suspension = setActive(false)
          .then(() => setActive(true))
          .finally(() => {
            settled = true
          })
        void suspension.catch(() => {})
        await expect
          .poll(async () => {
            const waiting = await db.execute(sql`
            SELECT pid FROM pg_stat_activity WHERE datname = current_database()
              AND ${admitting}::int = ANY(pg_blocking_pids(pid))
          `)
            return settled || waiting.length > 0
          })
          .toBe(true)
        return { admission, suspension }
      })
      const [run] = await Promise.all([pending.admission, pending.suspension])

      expect(await hasStop(run)).toBe(true)
      expect(await runControl(run)).toEqual(STOPPED)
    }
  )

  it('keeps a headless run admitted during suspension stopped after reactivation', async () => {
    const ownerId = await seedUser()
    const { organizationId, workspaceId } = await seedOrganization(ownerId)
    const directory = await seedDirectory(organizationId, { workspaceId })
    const suspended = await seedDirectoryMember(directory.connectionId, organizationId)
    await directory.setGroupMembers([suspended.scimUserId])
    const setActive = (active: boolean) =>
      patchScimUser.execute({
        principal: directory.principal,
        input: {
          scimUserId: suspended.scimUserId,
          operations: [{ op: 'replace', path: 'active', value: active }],
        },
      })
    await setActive(false)
    const { run, seeded } = await admitHeadlessRun(
      suspended.userId,
      await seedChat(suspended.userId, workspaceId),
      workspaceId
    )
    await setActive(true)

    expect(run.status).toBe('cancelled')
    expect(await toolAdmissionClosedAt(seeded)).not.toBeNull()
    expect(await runControl(seeded)).toEqual(STOPPED)
  })
})
