/** Deleting an account or workspace, or removing a member, admin or blocked owner, stops their runs. */

import { authMock, authMockFns } from '@sim/testing/mocks/auth.mock'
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

import { db } from '@sim/db'
import { idempotencyKey, member, organization, user } from '@sim/db/schema'
import { createSessionPrincipal } from '@sim/testing/factories/principal.factory'
import { sleep } from '@sim/utils/helpers'
import { generateId } from '@sim/utils/id'
import { eq } from 'drizzle-orm'
import { NextRequest } from 'next/server'
import { getRedisClient } from '@/lib/core/config/redis'
import { admitChatTurn } from '@/lib/mothership/chat/application/admit-turn'
import { abortRun, steerRun } from '@/lib/mothership/request/application/controls'
import {
  grantWrite,
  hasStop,
  LIVE,
  organizationIds,
  pushedStops,
  releaseWorker,
  runControl,
  seedOrganization,
  seedRun,
  seedUser,
  seedWorkspace,
  STOPPED,
  useRemovalSuite,
} from '@/lib/mothership/request/application/removal-stops-runs.test-helpers'
import {
  acquirePendingChatStream,
  getLocalChatStreamLease,
  releasePendingChatStream,
} from '@/lib/mothership/request/session/abort'
import { chatStreamLockKey } from '@/lib/mothership/request/session/controller-lease'
import {
  removeOrganizationMemberRecord,
  updateOrganizationMemberRecord,
} from '@/lib/organizations/member-manager'
import { changeMemberRoleTx } from '@/lib/organizations/members/lifecycle'
import { AccountDeletionBlockedError, deleteUserAccount } from '@/lib/users/account-deletion'
import { revokeWorkspaceAccessTx } from '@/lib/workspaces/access/workspace-access'
import { removeWorkspaceMemberRecord } from '@/lib/workspaces/permissions/member-removal-store'
import { DELETE as deleteWorkspace } from '@/app/api/workspaces/[id]/route'

/** Runs whether or not the suite does, so a skipped suite never leaks the worker or env. */
afterAll(() => releaseWorker(worker, inheritedEnv))

describe('removing a run’s chat, owner or access stops the run', () => {
  useRemovalSuite(worker)

  it('stops a deleted account’s runs in every workspace it erases, and no one else’s', async () => {
    const ownerId = await seedUser()
    const departingId = await seedUser()
    const first = await seedRun({
      userId: departingId,
      workspaceId: await seedWorkspace(departingId),
    })
    const second = await seedRun({
      userId: departingId,
      workspaceId: await seedWorkspace(departingId),
    })
    const bystander = await seedRun({ userId: ownerId, workspaceId: await seedWorkspace(ownerId) })

    await deleteUserAccount(departingId, { recordIdentity: false })

    await expect.poll(pushedStops).toEqual([first.streamId, second.streamId].sort())
    expect(await runControl(first)).toEqual(STOPPED)
    expect(await runControl(second)).toEqual(STOPPED)
    expect(await runControl(bystander)).toEqual(LIVE)
  })

  it('stops nothing when the account deletion is refused', async () => {
    const ownerId = await seedUser()
    const departingId = await seedUser()
    const run = await seedRun({
      userId: departingId,
      workspaceId: await seedWorkspace(ownerId, [departingId]),
    })

    await expect(deleteUserAccount(departingId, { recordIdentity: false })).rejects.toBeInstanceOf(
      AccountDeletionBlockedError
    )

    expect(pushedStops()).toEqual([])
    expect(await hasStop(run)).toBe(false)
    expect(await runControl(run)).toEqual(LIVE)
  })

  it('stops every member’s runs in an archived workspace and none elsewhere', async () => {
    const ownerId = await seedUser()
    const memberId = await seedUser()
    const archived = await seedWorkspace(ownerId, [memberId])
    const ownerRun = await seedRun({ userId: ownerId, workspaceId: archived })
    const memberRun = await seedRun({ userId: memberId, workspaceId: archived })
    const elsewhere = await seedRun({
      userId: memberId,
      workspaceId: await seedWorkspace(memberId),
    })

    await seedWorkspace(ownerId)
    authMockFns.mockGetSession.mockResolvedValue({
      user: { id: ownerId },
      session: { id: generateId() },
    })

    const response = await deleteWorkspace(
      new NextRequest(`http://localhost/api/workspaces/${archived}`, {
        method: 'DELETE',
        body: '{}',
      }),
      { params: Promise.resolve({ id: archived }) }
    )

    expect(response.status).toBe(200)

    await expect.poll(pushedStops).toEqual([ownerRun.streamId, memberRun.streamId].sort())
    expect(await runControl(ownerRun)).toEqual(STOPPED)
    expect(await runControl(memberRun)).toEqual(STOPPED)
    expect(await runControl(elsewhere)).toEqual(LIVE)
  })

  it('stops a removed member’s runs in that workspace only', async () => {
    const ownerId = await seedUser()
    const memberId = await seedUser()
    const left = await seedWorkspace(ownerId, [memberId])
    const removedRun = await seedRun({ userId: memberId, workspaceId: left })
    const ownerRun = await seedRun({ userId: ownerId, workspaceId: left })
    const elsewhere = await seedRun({
      userId: memberId,
      workspaceId: await seedWorkspace(memberId),
    })

    await removeWorkspaceMemberRecord(
      left,
      memberId,
      { kind: 'user', userId: ownerId },
      { actorId: ownerId }
    )

    await expect.poll(pushedStops).toEqual([removedRun.streamId])
    expect(await hasStop(removedRun)).toBe(true)
    expect(await runControl(removedRun)).toEqual(STOPPED)
    expect(await runControl(ownerRun)).toEqual(LIVE)
    expect(await runControl(elsewhere)).toEqual(LIVE)
  })

  it('keeps an organization admin’s run when only their explicit grant is withdrawn', async () => {
    const ownerId = await seedUser()
    const adminId = await seedUser()
    const { organizationId, workspaceId } = await seedOrganization(ownerId)
    await db
      .insert(member)
      .values({ id: generateId(), organizationId, userId: adminId, role: 'admin' })
    await grantWrite(adminId, workspaceId)
    const run = await seedRun({ userId: adminId, workspaceId })

    const revocation = await db.transaction((tx) =>
      revokeWorkspaceAccessTx(tx, { workspaceId, userId: adminId })
    )

    expect(revocation).toMatchObject({ revoked: true, stoppedRuns: [] })
    expect(await hasStop(run)).toBe(false)
    expect(await runControl(run)).toEqual(LIVE)
  })

  it('stops an organization admin’s runs once a demotion ends their derived access', async () => {
    const ownerId = await seedUser()
    const adminId = await seedUser()
    const { organizationId, workspaceId } = await seedOrganization(ownerId)
    await db
      .insert(member)
      .values({ id: generateId(), organizationId, userId: adminId, role: 'admin' })
    const derived = await seedRun({ userId: adminId, workspaceId })
    const granted = await seedRun({ userId: adminId, workspaceId: await seedWorkspace(ownerId) })
    await grantWrite(adminId, granted.workspaceId ?? '')

    await updateOrganizationMemberRecord({
      organizationId,
      userId: adminId,
      role: 'member',
      actorUserId: ownerId,
      auditActor: { actorId: ownerId },
    })

    await expect.poll(pushedStops).toEqual([derived.streamId])
    expect(await runControl(derived)).toEqual(STOPPED)
    expect(await runControl(granted)).toEqual(LIVE)
  })

  it('records Stop when a directory withdraws an admin’s grant and then their admin role', async () => {
    const ownerId = await seedUser()
    const adminId = await seedUser()
    const { organizationId, workspaceId } = await seedOrganization(ownerId)
    await db
      .insert(member)
      .values({ id: generateId(), organizationId, userId: adminId, role: 'admin' })
    await grantWrite(adminId, workspaceId)
    const run = await seedRun({ userId: adminId, workspaceId })

    await db.transaction(async (tx) => {
      await revokeWorkspaceAccessTx(tx, { workspaceId, userId: adminId })
      await changeMemberRoleTx(tx, { organizationId, userId: adminId, role: 'member' })
    })

    expect(await hasStop(run)).toBe(true)
    expect(await runControl(run)).toEqual(STOPPED)
  })

  it('stops a removed organization member’s Assistant runs', async () => {
    const ownerId = await seedUser()
    const memberId = await seedUser()
    const organizationId = generateId()
    organizationIds.push(organizationId)
    await db
      .insert(organization)
      .values({ id: organizationId, name: 'Run removal fixture', slug: organizationId })
    await db.insert(member).values([
      { id: generateId(), organizationId, userId: ownerId, role: 'owner' },
      { id: generateId(), organizationId, userId: memberId, role: 'member' },
    ])
    const removedRun = await seedRun({ userId: memberId, organizationId })
    const ownerRun = await seedRun({ userId: ownerId, organizationId })

    await removeOrganizationMemberRecord({
      organizationId,
      userId: memberId,
      actorUserId: ownerId,
      auditActor: { actorId: ownerId },
    })

    await expect.poll(pushedStops).toEqual([removedRun.streamId])
    expect(await runControl(removedRun)).toEqual(STOPPED)
    expect(await runControl(ownerRun)).toEqual(LIVE)
  })

  it('stops an external collaborator’s runs in the organization’s workspaces only', async () => {
    const ownerId = await seedUser()
    const externalId = await seedUser()
    const { organizationId, workspaceId } = await seedOrganization(ownerId)
    await grantWrite(externalId, workspaceId)
    const removedRun = await seedRun({ userId: externalId, workspaceId })
    const elsewhere = await seedRun({
      userId: externalId,
      workspaceId: await seedWorkspace(externalId),
    })

    await removeOrganizationMemberRecord({
      organizationId,
      userId: externalId,
      actorUserId: ownerId,
      auditActor: { actorId: ownerId },
    })

    await expect.poll(pushedStops).toEqual([removedRun.streamId])
    expect(await runControl(removedRun)).toEqual(STOPPED)
    expect(await runControl(elsewhere)).toEqual(LIVE)
  })

  it('delivers the Stop it recorded even when there was no access left to remove', async () => {
    const ownerId = await seedUser()
    const externalId = await seedUser()
    const { organizationId, workspaceId } = await seedOrganization(ownerId)
    const run = await seedRun({ userId: externalId, workspaceId })

    await expect(
      removeOrganizationMemberRecord({
        organizationId,
        userId: externalId,
        actorUserId: ownerId,
        auditActor: { actorId: ownerId },
      })
    ).rejects.toThrow('External workspace member not found')

    await expect.poll(pushedStops).toEqual([run.streamId])
  })

  it('delivers each Stop once when leaving a workspace also ends the organization membership', async () => {
    const ownerId = await seedUser()
    const memberId = await seedUser()
    const { organizationId, workspaceId } = await seedOrganization(ownerId)
    await db
      .insert(member)
      .values({ id: generateId(), organizationId, userId: memberId, role: 'member' })
    await grantWrite(memberId, workspaceId)
    const workspaceRun = await seedRun({ userId: memberId, workspaceId })
    const assistantRun = await seedRun({ userId: memberId, organizationId })
    /** A live controller keeps the run unsettled, as it would be while both removals commit. */
    await getRedisClient().set(
      chatStreamLockKey(workspaceRun.chatId),
      workspaceRun.streamId,
      'EX',
      60
    )

    await removeWorkspaceMemberRecord(
      workspaceId,
      memberId,
      { kind: 'user', userId: ownerId },
      { actorId: ownerId }
    )

    const expected = [workspaceRun.streamId, assistantRun.streamId].sort()
    await expect.poll(pushedStops).toEqual(expected)
    await sleep(300)
    expect(pushedStops()).toEqual(expected)
    await getRedisClient().del(chatStreamLockKey(workspaceRun.chatId))
  })

  it('answers Stop for a suspended owner’s run', async () => {
    const ownerId = await seedUser()
    const run = await seedRun({ userId: ownerId, workspaceId: await seedWorkspace(ownerId) })

    await db.update(user).set({ banned: true }).where(eq(user.id, ownerId))

    expect(await runControl(run)).toEqual(STOPPED)
  })

  it('lets a blocked owner Stop their run, and neither steer nor send, nor anyone else Stop it', async () => {
    const ownerId = await seedUser()
    const memberId = await seedUser()
    const workspaceId = await seedWorkspace(ownerId, [memberId])
    const run = await seedRun({ userId: ownerId, workspaceId })
    await db.update(user).set({ banned: true }).where(eq(user.id, ownerId))
    const owner = createSessionPrincipal({ userId: ownerId, sessionId: generateId() })
    const input = { streamId: run.streamId, chatId: run.chatId, workspaceId }

    await expect(
      steerRun.execute({
        principal: owner,
        input: { ...input, steeringId: generateId(), content: 'Keep going' },
      })
    ).rejects.toMatchObject({ code: 'forbidden' })
    const sendStreamId = generateId()
    expect(await acquirePendingChatStream(run.chatId, sendStreamId, 0)).toBe(true)
    const lease = getLocalChatStreamLease(run.chatId, sendStreamId)
    if (!lease) throw new Error('The send needs its chat lease')
    const sendClaim = { normalizedKey: `run-removal:${generateId()}`, claimToken: generateId() }
    await db
      .insert(idempotencyKey)
      .values({ key: sendClaim.normalizedKey, result: { claimToken: sendClaim.claimToken } })
    await expect(
      admitChatTurn
        .execute({
          principal: owner,
          input: {
            chatId: run.chatId,
            runId: generateId(),
            executionId: generateId(),
            requestId: generateId(),
            message: { id: sendStreamId, content: 'Start over' },
            recovery: {
              kind: 'interactive_stream',
              workerRoute: '/api/mothership',
              clientToolPickupExpected: false,
              request: {
                userId: ownerId,
                chatId: run.chatId,
                messageId: sendStreamId,
                workspaceId,
                message: 'Start over',
              },
            },
            lease,
            sendClaim,
            notifyWorkspaceStatus: false,
          },
        })
        .finally(() => releasePendingChatStream(run.chatId, sendStreamId, lease))
    ).rejects.toMatchObject({ code: 'forbidden' })
    await expect(
      abortRun.execute({
        principal: createSessionPrincipal({ userId: memberId, sessionId: generateId() }),
        input,
      })
    ).rejects.toMatchObject({ code: 'not_found' })
    expect(await hasStop(run)).toBe(false)
    expect(pushedStops()).toEqual([])

    await expect(abortRun.execute({ principal: owner, input })).resolves.toMatchObject({
      aborted: true,
    })
    expect(await hasStop(run)).toBe(true)
    expect(pushedStops()).toEqual([run.streamId])
  })
})
