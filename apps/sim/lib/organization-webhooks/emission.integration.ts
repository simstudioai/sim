/**
 * Organization webhook events against real PostgreSQL: the `permissions` triggers and the
 * application emitter both record through `enqueue_organization_webhook_event`, inside the
 * writer's transaction, only when an active endpoint subscribes, and the outbox worker fans each
 * event out once.
 */
import { db } from '@sim/db'
import {
  member,
  organization,
  organizationWebhookDelivery,
  organizationWebhookEndpoint,
  organizationWebhookEvent,
  outboxEvent,
  permissions,
  user,
  workspace,
} from '@sim/db/schema'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { generateId } from '@sim/utils/id'
import { and, asc, eq, inArray, like, sql } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { enqueueOutboxEvent, processOutboxEventById } from '@/lib/core/outbox/service'
import { fanOutOrganizationWebhookEvent } from '@/lib/organization-webhooks/deliveries'
import { emitOrganizationWebhookEventTx } from '@/lib/organization-webhooks/emit'
import {
  ORGANIZATION_WEBHOOK_DRAIN_EVENT,
  ORGANIZATION_WEBHOOK_FANOUT_EVENT,
  type OrganizationWebhookEventType,
} from '@/lib/organization-webhooks/events'
import { organizationWebhookOutboxHandlers } from '@/lib/organization-webhooks/outbox'

const organizationId = generateId()
const otherOrganizationId = generateId()
const ownerId = generateId()
const memberId = generateId()
const departingId = generateId()
const workspaceId = generateId()
const secondWorkspaceId = generateId()
const personalWorkspaceId = generateId()
const workspaceIds = [workspaceId, secondWorkspaceId, personalWorkspaceId]
const organizationIds = [organizationId, otherOrganizationId]

async function registerEndpoint(
  orgId: string,
  eventTypes: OrganizationWebhookEventType[],
  status: 'active' | 'disabled' = 'active'
): Promise<string> {
  const id = generateId()
  await db.insert(organizationWebhookEndpoint).values({
    id,
    organizationId: orgId,
    url: 'https://hooks.example.test/sim',
    eventTypes,
    encryptedSecret: 'not-read-by-these-tests',
    status,
    ...(status === 'disabled' ? { disabledReason: 'manual' as const, disabledAt: new Date() } : {}),
  })
  return id
}

function eventsOf(orgId: string) {
  return db
    .select()
    .from(organizationWebhookEvent)
    .where(eq(organizationWebhookEvent.organizationId, orgId))
    .orderBy(asc(organizationWebhookEvent.createdAt), asc(organizationWebhookEvent.id))
}

async function countFanOutRows(): Promise<number> {
  const [row] = await db
    .select({ total: sql<number>`count(*)::int` })
    .from(outboxEvent)
    .where(like(outboxEvent.id, `${ORGANIZATION_WEBHOOK_FANOUT_EVENT}:%`))
  return row?.total ?? 0
}

function grant(userId: string, entityId: string, permissionType: 'read' | 'write' | 'admin') {
  return { id: generateId(), userId, entityType: 'workspace', entityId, permissionType } as const
}

describe('organization webhook event emission in PostgreSQL', () => {
  beforeAll(async () => {
    const now = new Date()
    await db.insert(user).values(
      [ownerId, memberId].map((id) => ({
        id,
        name: 'Webhook emission fixture',
        email: `${id}@webhook-emission.test`,
        emailVerified: true,
        createdAt: now,
        updatedAt: now,
      }))
    )
    await db
      .insert(organization)
      .values(organizationIds.map((id) => ({ id, name: 'Webhook emission', slug: id })))
    await db
      .insert(member)
      .values({ id: generateId(), organizationId, userId: ownerId, role: 'owner' })
    await insertWorkspaceFixture(db, [
      {
        id: workspaceId,
        name: 'Organization workspace',
        ownerId,
        billedAccountUserId: ownerId,
        workspaceMode: 'organization',
        organizationId,
      },
      {
        id: secondWorkspaceId,
        name: 'Second organization workspace',
        ownerId,
        billedAccountUserId: ownerId,
        workspaceMode: 'organization',
        organizationId,
      },
      { id: personalWorkspaceId, name: 'Personal', ownerId, billedAccountUserId: ownerId },
    ])
  })

  afterEach(async () => {
    const events = await db
      .select({ id: organizationWebhookEvent.id })
      .from(organizationWebhookEvent)
      .where(inArray(organizationWebhookEvent.organizationId, organizationIds))
    const endpoints = await db
      .select({ id: organizationWebhookEndpoint.id })
      .from(organizationWebhookEndpoint)
      .where(inArray(organizationWebhookEndpoint.organizationId, organizationIds))
    const outboxIds = events.map(({ id }) => `${ORGANIZATION_WEBHOOK_FANOUT_EVENT}:${id}`)
    if (outboxIds.length) await db.delete(outboxEvent).where(inArray(outboxEvent.id, outboxIds))
    if (endpoints.length) {
      await db.delete(outboxEvent).where(
        and(
          eq(outboxEvent.eventType, ORGANIZATION_WEBHOOK_DRAIN_EVENT),
          inArray(
            sql`${outboxEvent.payload} ->> 'endpointId'`,
            endpoints.map(({ id }) => id)
          )
        )
      )
    }
    await db
      .delete(organizationWebhookEndpoint)
      .where(inArray(organizationWebhookEndpoint.organizationId, organizationIds))
    await db.delete(permissions).where(inArray(permissions.entityId, workspaceIds))
    await db
      .delete(organizationWebhookEvent)
      .where(inArray(organizationWebhookEvent.organizationId, organizationIds))
  })

  afterAll(async () => {
    await deleteWorkspaceFixture(db, inArray(workspace.id, workspaceIds))
    await db.delete(organization).where(inArray(organization.id, organizationIds))
    await db.delete(user).where(inArray(user.id, [ownerId, memberId, departingId]))
  })

  it('records an added member once, with the fan-out row enqueueOutboxEvent would write', async () => {
    await registerEndpoint(organizationId, ['workspace.member.added'])
    const referenceId = `reference:${generateId()}`
    await db.transaction(async (tx) => {
      await tx.insert(permissions).values(grant(memberId, workspaceId, 'write'))
      await enqueueOutboxEvent(
        tx,
        ORGANIZATION_WEBHOOK_FANOUT_EVENT,
        { eventId: 'reference' },
        { id: referenceId, maxAttempts: 50 }
      )
    })

    const [event, ...others] = await eventsOf(organizationId)
    expect(others).toEqual([])
    expect(event.id).toMatch(/^evt_[0-9a-f]{32}$/)
    expect(event.payload).toEqual({
      id: event.id,
      type: 'workspace.member.added',
      createdAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/),
      organizationId,
      data: { workspaceId, userId: memberId, permission: 'write' },
    })
    const envelope = event.payload as { createdAt: string }
    expect(Math.abs(Date.parse(envelope.createdAt) - event.createdAt.getTime())).toBeLessThan(2)

    const [fanOut, reference] = await Promise.all(
      [`${ORGANIZATION_WEBHOOK_FANOUT_EVENT}:${event.id}`, referenceId].map(async (id) => {
        const [row] = await db.select().from(outboxEvent).where(eq(outboxEvent.id, id))
        return row
      })
    )
    try {
      expect(fanOut.payload).toEqual({ eventId: event.id })
      const comparable = (row: typeof fanOut) => {
        const { id, payload, availableAt, ...rest } = row
        return {
          ...rest,
          availableAtNearCreation:
            Math.abs(availableAt.getTime() - rest.createdAt.getTime()) < 5_000,
        }
      }
      expect(comparable(fanOut)).toEqual(comparable(reference))
      expect(fanOut).toMatchObject({
        eventType: ORGANIZATION_WEBHOOK_FANOUT_EVENT,
        status: 'pending',
        attempts: 0,
        maxAttempts: 50,
        lockedAt: null,
        lastError: null,
        processedAt: null,
      })
    } finally {
      await db.delete(outboxEvent).where(eq(outboxEvent.id, referenceId))
    }
  })

  it('records nothing when no active endpoint of the organization subscribes', async () => {
    await registerEndpoint(organizationId, ['workspace.member.added'], 'disabled')
    await registerEndpoint(organizationId, ['workspace.member.removed'])
    await registerEndpoint(otherOrganizationId, ['workspace.member.added'])
    const fanOutRowsBefore = await countFanOutRows()

    await db
      .insert(permissions)
      .values([grant(memberId, workspaceId, 'read'), grant(memberId, personalWorkspaceId, 'admin')])
    const emitted = await emitOrganizationWebhookEventTx(db, {
      organizationId,
      type: 'access_request.created',
      data: {
        accessRequest: {
          id: 'request-1',
          requesterId: memberId,
          workspaceId,
          requestedFor: 'requester',
          target: { kind: 'feature', configKey: 'hideTablesTab' },
          status: 'pending',
          filedBy: null,
          createdAt: new Date().toISOString(),
          expiresAt: null,
        },
      },
    })

    expect(emitted).toBeNull()
    expect(await eventsOf(organizationId)).toEqual([])
    expect(await eventsOf(otherOrganizationId)).toEqual([])
    expect(await countFanOutRows()).toBe(fanOutRowsBefore)
  })

  it('sends nothing for a change that rolls back', async () => {
    await registerEndpoint(organizationId, ['workspace.member.added', 'access_request.created'])
    const fanOutRowsBefore = await countFanOutRows()

    await expect(
      db.transaction(async (tx) => {
        await tx.insert(permissions).values(grant(memberId, workspaceId, 'write'))
        const eventId = await emitOrganizationWebhookEventTx(tx, {
          organizationId,
          type: 'access_request.created',
          data: {
            accessRequest: {
              id: 'request-2',
              requesterId: memberId,
              workspaceId,
              requestedFor: 'requester',
              target: { kind: 'feature', configKey: 'hideTablesTab' },
              status: 'pending',
              filedBy: null,
              createdAt: new Date().toISOString(),
              expiresAt: null,
            },
          },
        })
        expect(eventId).toMatch(/^evt_/)
        throw new Error('the change failed after emitting')
      })
    ).rejects.toThrow('the change failed after emitting')

    expect(await eventsOf(organizationId)).toEqual([])
    expect(await countFanOutRows()).toBe(fanOutRowsBefore)
  })

  it('emits only additions and removals of workspace members, including a deleted account', async () => {
    await registerEndpoint(organizationId, ['workspace.member.added', 'workspace.member.removed'])
    await db.insert(user).values({
      id: departingId,
      name: 'Departing member',
      email: `${departingId}@webhook-emission.test`,
      emailVerified: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    })

    const first = grant(memberId, workspaceId, 'read')
    await db.insert(permissions).values(first)
    await db
      .update(permissions)
      .set({ permissionType: 'admin' })
      .where(eq(permissions.id, first.id))
    await db
      .insert(permissions)
      .values(grant(memberId, workspaceId, 'write'))
      .onConflictDoNothing()
    await db
      .insert(permissions)
      .values(grant(memberId, workspaceId, 'write'))
      .onConflictDoUpdate({
        target: [permissions.userId, permissions.entityType, permissions.entityId],
        set: { permissionType: 'write' },
      })
    await db
      .insert(permissions)
      .values([
        grant(departingId, workspaceId, 'read'),
        grant(departingId, secondWorkspaceId, 'write'),
      ])
    await db.delete(permissions).where(eq(permissions.id, first.id))
    await db.delete(user).where(eq(user.id, departingId))

    const events = await eventsOf(organizationId)
    const summary = events.map(({ type, payload }) => ({
      type,
      data: (payload as { data: unknown }).data,
    }))
    expect(summary).toEqual(
      expect.arrayContaining([
        {
          type: 'workspace.member.added',
          data: { workspaceId, userId: memberId, permission: 'read' },
        },
        {
          type: 'workspace.member.added',
          data: { workspaceId, userId: departingId, permission: 'read' },
        },
        {
          type: 'workspace.member.added',
          data: { workspaceId: secondWorkspaceId, userId: departingId, permission: 'write' },
        },
        { type: 'workspace.member.removed', data: { workspaceId, userId: memberId } },
        { type: 'workspace.member.removed', data: { workspaceId, userId: departingId } },
        {
          type: 'workspace.member.removed',
          data: { workspaceId: secondWorkspaceId, userId: departingId },
        },
      ])
    )
    expect(summary).toHaveLength(6)
  })

  it('fans an event recorded by the trigger out once and queues a drain per endpoint', async () => {
    const subscribed = [
      await registerEndpoint(organizationId, ['workspace.member.added']),
      await registerEndpoint(organizationId, ['workspace.member.added', 'access_request.created']),
    ]
    await registerEndpoint(organizationId, ['access_request.created'])
    await db.insert(permissions).values(grant(memberId, workspaceId, 'write'))
    const [event] = await eventsOf(organizationId)
    const fanOutId = `${ORGANIZATION_WEBHOOK_FANOUT_EVENT}:${event.id}`

    // The row takes the database's clock, which can run a moment ahead of this process's.
    await db
      .update(outboxEvent)
      .set({ availableAt: new Date(Date.now() - 1_000) })
      .where(eq(outboxEvent.id, fanOutId))
    expect(await processOutboxEventById(fanOutId, organizationWebhookOutboxHandlers)).toBe(
      'completed'
    )
    expect(await fanOutOrganizationWebhookEvent(event.id)).toBe(0)

    const deliveries = await db
      .select()
      .from(organizationWebhookDelivery)
      .where(eq(organizationWebhookDelivery.eventId, event.id))
    expect(deliveries.map(({ endpointId }) => endpointId).sort()).toEqual([...subscribed].sort())
    for (const delivery of deliveries) {
      expect(delivery).toMatchObject({ status: 'pending', attempts: 0, redeliveryOfId: null })
      expect(delivery.expiresAt.getTime() - delivery.createdAt.getTime()).toBeGreaterThan(
        23 * 60 * 60_000
      )
    }
    const drains = await db
      .select({ payload: outboxEvent.payload, status: outboxEvent.status })
      .from(outboxEvent)
      .where(
        and(
          eq(outboxEvent.eventType, ORGANIZATION_WEBHOOK_DRAIN_EVENT),
          inArray(sql`${outboxEvent.payload} ->> 'endpointId'`, subscribed)
        )
      )
    expect(
      drains.map(({ payload }) => (payload as { endpointId: string }).endpointId).sort()
    ).toEqual([...subscribed].sort())
    expect(drains.every(({ status }) => status === 'pending')).toBe(true)
  })
})
