/**
 * Organization webhook management and delivery against real PostgreSQL and a local HTTP
 * receiver: who may manage endpoints, the endpoint cap, secret storage and rotation, signing,
 * retries, redelivery, and turning off an endpoint that keeps failing.
 */
import { createHmac } from 'node:crypto'
import { createServer, type IncomingHttpHeaders, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { OrganizationApiKeyPrincipal, Principal, SessionPrincipal } from '@sim/auth/principal'
import { db } from '@sim/db'
import {
  member,
  organization,
  organizationApiKey,
  organizationWebhookDelivery,
  organizationWebhookEndpoint,
  organizationWebhookEvent,
  outboxEvent,
  user,
} from '@sim/db/schema'
import { createDeferred } from '@sim/testing/helpers/deferred'
import { emailMailerMock, emailMailerMockFns } from '@sim/testing/mocks/email-mailer.mock'
import { sleep } from '@sim/utils/helpers'
import { generateId } from '@sim/utils/id'
import { and, eq, inArray, like, sql } from 'drizzle-orm'
import { NextRequest } from 'next/server'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

const plan = vi.hoisted(() => ({ entitled: true }))
vi.mock('@/lib/messaging/email/mailer', () => emailMailerMock)
/** A host whose DNS lookup never answers, for the attempt deadline. */
const HANGING_DNS_HOST = 'dns-hangs.webhook-delivery.test'
vi.mock('@/lib/core/security/input-validation.server', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('@/lib/core/security/input-validation.server')>()
  return {
    ...actual,
    validateUrlWithDNS: (...args: Parameters<typeof actual.validateUrlWithDNS>) => {
      const [url, , , options] = args
      if (!url?.includes(HANGING_DNS_HOST)) return actual.validateUrlWithDNS(...args)
      return new Promise<never>((_, reject) => {
        options?.signal?.addEventListener('abort', () => reject(options.signal?.reason), {
          once: true,
        })
      })
    },
  }
})
vi.mock('@/lib/billing/core/subscription', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/billing/core/subscription')>()),
  isOrganizationFeatureEntitled: async () => plan.entitled,
}))

import { generateOrganizationApiKey, hashApiKey } from '@/lib/api-key/crypto'
import { enqueueOutboxEvent, processOutboxEventById } from '@/lib/core/outbox/service'
import { decryptSecret } from '@/lib/core/security/encryption'
import {
  listOrganizationWebhookDeliveries,
  redeliverOrganizationWebhook,
} from '@/lib/organization-webhooks/application/deliveries'
import {
  createOrganizationWebhook,
  deleteOrganizationWebhook,
  getOrganizationWebhook,
  listOrganizationWebhooks,
  rotateOrganizationWebhookSecret,
  updateOrganizationWebhook,
} from '@/lib/organization-webhooks/application/endpoints'
import { fanOutOrganizationWebhookEvent } from '@/lib/organization-webhooks/deliveries'
import { drainOrganizationWebhookEndpoint } from '@/lib/organization-webhooks/drain'
import { emitOrganizationWebhookEventTx } from '@/lib/organization-webhooks/emit'
import {
  ORGANIZATION_WEBHOOK_DISABLED_NOTICE_EVENT,
  ORGANIZATION_WEBHOOK_DRAIN_EVENT,
  ORGANIZATION_WEBHOOK_FANOUT_EVENT,
} from '@/lib/organization-webhooks/events'
import { organizationWebhookOutboxHandlers } from '@/lib/organization-webhooks/outbox'
import { pruneOrganizationWebhookHistory } from '@/lib/organization-webhooks/retention'
import { POST as redeliverRoute } from '@/app/api/v2/organizations/[organizationId]/webhooks/[webhookId]/deliveries/[deliveryId]/redeliver/route'
import { POST as rotateSecretRoute } from '@/app/api/v2/organizations/[organizationId]/webhooks/[webhookId]/rotate-secret/route'

const HOUR_MS = 60 * 60_000

const organizationId = generateId()
const otherOrganizationId = generateId()
const ownerId = generateId()
const memberId = generateId()
const adminId = generateId()
const otherOwnerId = generateId()
const organizationIds = [organizationId, otherOrganizationId]
const userIds = [ownerId, memberId, adminId, otherOwnerId]

const session = (userId: string): SessionPrincipal => ({
  kind: 'session',
  userId,
  sessionId: generateId(),
})
const organizationKey = (
  scopes: OrganizationApiKeyPrincipal['scopes'],
  orgId = organizationId
): OrganizationApiKeyPrincipal => ({
  kind: 'organization_api_key',
  organizationId: orgId,
  keyId: generateId(),
  keyName: 'Approval automation',
  scopes,
})

interface ReceivedRequest {
  path: string
  headers: IncomingHttpHeaders
  body: string
}

const received: ReceivedRequest[] = []
let respond: (response: ServerResponse) => void = (response) => response.writeHead(200).end()
const receiver = createServer(async (request, response) => {
  let body = ''
  for await (const chunk of request) body += chunk
  received.push({ path: request.url ?? '', headers: request.headers, body })
  respond(response)
})
let receiverUrl = ''

/** The `v1` signatures in an `X-Sim-Signature` header that verify against `secret`. */
function verifiedSignatures(request: ReceivedRequest, secret: string): number {
  const parts = String(request.headers['x-sim-signature']).split(',')
  const timestamp = parts.find((part) => part.startsWith('t='))?.slice(2)
  const expected = createHmac('sha256', secret).update(`${timestamp}.${request.body}`).digest('hex')
  return parts.filter((part) => part === `v1=${expected}`).length
}

function signatureCount(request: ReceivedRequest): number {
  return String(request.headers['x-sim-signature'])
    .split(',')
    .filter((part) => part.startsWith('v1=')).length
}

function createEndpoint(principal: Principal = session(ownerId), url = receiverUrl) {
  return createOrganizationWebhook.execute({
    principal,
    input: { organizationId, url, eventTypes: ['access_request.created'] },
  })
}

/** Records an access request event for the organization, without fanning it out. */
async function emitEvent(): Promise<string> {
  const eventId = await emitOrganizationWebhookEventTx(db, {
    organizationId,
    type: 'access_request.created',
    data: {
      accessRequest: {
        id: generateId(),
        requesterId: memberId,
        workspaceId: null,
        requestedFor: 'requester',
        target: { kind: 'usage_limit', id: 'member' },
        status: 'pending',
        filedBy: null,
        createdAt: new Date().toISOString(),
        expiresAt: null,
      },
    },
  })
  if (!eventId) throw new Error('No endpoint subscribed to the fixture event')
  return eventId
}

/** Emits an event and fans it out; returns the delivery to each subscribed endpoint. */
async function emitAndFanOut(): Promise<{ eventId: string; deliveryIds: string[] }> {
  const eventId = await emitEvent()
  // The row takes the database's clock, which can run a moment ahead of this process's.
  await db
    .update(outboxEvent)
    .set({ availableAt: new Date(Date.now() - 1_000) })
    .where(eq(outboxEvent.id, `${ORGANIZATION_WEBHOOK_FANOUT_EVENT}:${eventId}`))
  await processOutboxEventById(
    `${ORGANIZATION_WEBHOOK_FANOUT_EVENT}:${eventId}`,
    organizationWebhookOutboxHandlers
  )
  const deliveries = await db
    .select({ id: organizationWebhookDelivery.id })
    .from(organizationWebhookDelivery)
    .where(eq(organizationWebhookDelivery.eventId, eventId))
  return { eventId, deliveryIds: deliveries.map(({ id }) => id) }
}

/** The endpoint's drain rows still waiting to run. */
function pendingDrains(endpointId: string) {
  return db
    .select({
      id: outboxEvent.id,
      attempts: outboxEvent.attempts,
      availableAt: outboxEvent.availableAt,
    })
    .from(outboxEvent)
    .where(
      and(
        eq(outboxEvent.eventType, ORGANIZATION_WEBHOOK_DRAIN_EVENT),
        eq(outboxEvent.status, 'pending'),
        sql`${outboxEvent.payload} ->> 'endpointId' = ${endpointId}`
      )
    )
}

/** Runs the endpoint's pending drain now, whatever wait it was given. */
async function drain(endpointId: string): Promise<string> {
  const rows = await pendingDrains(endpointId)
  let outcome = 'none'
  for (const { id } of rows) {
    await db
      .update(outboxEvent)
      .set({ availableAt: new Date(Date.now() - 1_000) })
      .where(eq(outboxEvent.id, id))
    outcome = await processOutboxEventById(id, organizationWebhookOutboxHandlers)
  }
  return outcome
}

/** Resolves once the receiver has taken `count` requests. */
async function receivedAtLeast(count: number) {
  while (received.length < count) await sleep(10)
}

/** Makes the deliveries due now, as their retry times arriving would. */
async function makeDue(deliveryIds: string[]) {
  await db
    .update(organizationWebhookDelivery)
    .set({ nextAttemptAt: new Date(Date.now() - 1_000) })
    .where(inArray(organizationWebhookDelivery.id, deliveryIds))
}

/**
 * Moves the endpoint and its deliveries `ms` into the past, as if that much time had gone by: every
 * timestamp the drain compares with the clock shifts back.
 */
async function elapse(endpointId: string, ms: number) {
  const by = sql`${ms} * interval '1 millisecond'`
  await db
    .update(organizationWebhookEndpoint)
    .set({
      failingSince: sql`${organizationWebhookEndpoint.failingSince} - ${by}`,
      lastFailureAt: sql`${organizationWebhookEndpoint.lastFailureAt} - ${by}`,
      lastSuccessAt: sql`${organizationWebhookEndpoint.lastSuccessAt} - ${by}`,
    })
    .where(eq(organizationWebhookEndpoint.id, endpointId))
  await db
    .update(organizationWebhookDelivery)
    .set({
      createdAt: sql`${organizationWebhookDelivery.createdAt} - ${by}`,
      expiresAt: sql`${organizationWebhookDelivery.expiresAt} - ${by}`,
      nextAttemptAt: sql`${organizationWebhookDelivery.nextAttemptAt} - ${by}`,
      lastAttemptAt: sql`${organizationWebhookDelivery.lastAttemptAt} - ${by}`,
      completedAt: sql`${organizationWebhookDelivery.completedAt} - ${by}`,
    })
    .where(eq(organizationWebhookDelivery.endpointId, endpointId))
}

/** Fails the delivery every 3 hours through its 24-hour window, then lets the expiry sweep end it. */
async function failThroughWindow(deliveryId: string) {
  const { endpointId } = await readDelivery(deliveryId)
  for (let hour = 0; hour < 24; hour += 3) {
    if (hour > 0) await elapse(endpointId, 3 * HOUR_MS)
    expect(await attempt(deliveryId)).toBe('pending')
  }
  await elapse(endpointId, 3 * HOUR_MS)
  expect(await drain(endpointId)).toBe('completed')
}

/** Makes the delivery due and drains its endpoint, as the next wake would. */
async function attempt(deliveryId: string) {
  await makeDue([deliveryId])
  return drain((await readDelivery(deliveryId)).endpointId)
}

async function readDelivery(deliveryId: string) {
  const [row] = await db
    .select()
    .from(organizationWebhookDelivery)
    .where(eq(organizationWebhookDelivery.id, deliveryId))
  return row
}

async function readEndpoint(webhookId: string) {
  const [row] = await db
    .select()
    .from(organizationWebhookEndpoint)
    .where(eq(organizationWebhookEndpoint.id, webhookId))
  return row
}

describe('organization webhooks in PostgreSQL', () => {
  beforeAll(async () => {
    await new Promise<void>((resolve) => receiver.listen(0, '127.0.0.1', resolve))
    receiverUrl = `http://127.0.0.1:${(receiver.address() as AddressInfo).port}/sim-events`
    const now = new Date()
    await db.insert(user).values(
      userIds.map((id) => ({
        id,
        name: 'Webhook delivery fixture',
        email: `${id}@webhook-delivery.test`,
        emailVerified: true,
        createdAt: now,
        updatedAt: now,
      }))
    )
    await db
      .insert(organization)
      .values(organizationIds.map((id) => ({ id, name: 'Webhook delivery', slug: id })))
    await db.insert(member).values([
      { id: generateId(), organizationId, userId: ownerId, role: 'owner' },
      { id: generateId(), organizationId, userId: memberId, role: 'member' },
      { id: generateId(), organizationId, userId: adminId, role: 'admin' },
      {
        id: generateId(),
        organizationId: otherOrganizationId,
        userId: otherOwnerId,
        role: 'owner',
      },
    ])
  })

  afterEach(async () => {
    plan.entitled = true
    respond = (response) => response.writeHead(200).end()
    received.length = 0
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
    for (const { id } of endpoints) {
      await db
        .delete(outboxEvent)
        .where(like(outboxEvent.id, `${ORGANIZATION_WEBHOOK_DISABLED_NOTICE_EVENT}:${id}:%`))
      await db
        .delete(outboxEvent)
        .where(
          and(
            eq(outboxEvent.eventType, ORGANIZATION_WEBHOOK_DRAIN_EVENT),
            sql`${outboxEvent.payload} ->> 'endpointId' = ${id}`
          )
        )
    }
    await db
      .delete(organizationWebhookEndpoint)
      .where(inArray(organizationWebhookEndpoint.organizationId, organizationIds))
    await db
      .delete(organizationWebhookEvent)
      .where(inArray(organizationWebhookEvent.organizationId, organizationIds))
  })

  afterAll(async () => {
    await new Promise((resolve) => receiver.close(resolve))
    await db.delete(organization).where(inArray(organization.id, organizationIds))
    await db.delete(user).where(inArray(user.id, userIds))
  })

  describe('management', () => {
    it('returns the signing secret only when created and stores it encrypted', async () => {
      const created = await createEndpoint()
      expect(created.secret).toMatch(/^whsec_[0-9a-f]{64}$/)

      const stored = await readEndpoint(created.id)
      expect(stored.encryptedSecret).not.toContain(created.secret)
      expect((await decryptSecret(stored.encryptedSecret)).decrypted).toBe(created.secret)

      const listed = await listOrganizationWebhooks.execute({
        principal: session(ownerId),
        input: { organizationId },
      })
      const read = await getOrganizationWebhook.execute({
        principal: session(ownerId),
        input: { organizationId, webhookId: created.id },
      })
      expect(JSON.stringify([listed, read])).not.toContain(created.secret)
      expect(read).not.toHaveProperty('secret')
    })

    it.each([
      ['plain HTTP to a public address', 'http://93.184.215.14/sim-events'],
      ['a private address', 'https://10.20.30.40/sim-events'],
      ['the metadata address', 'https://169.254.169.254/latest/meta-data'],
    ])('refuses %s', async (_name, url) => {
      await expect(createEndpoint(session(ownerId), url)).rejects.toMatchObject({
        code: 'validation',
      })
      expect(
        await listOrganizationWebhooks.execute({
          principal: session(ownerId),
          input: { organizationId },
        })
      ).toEqual([])
    })

    it('allows ten endpoints per organization, even when the last two race', async () => {
      for (let index = 0; index < 9; index++) await createEndpoint()

      const raced = await Promise.allSettled([createEndpoint(), createEndpoint()])
      expect(raced.filter(({ status }) => status === 'fulfilled')).toHaveLength(1)
      expect(raced.find(({ status }) => status === 'rejected')).toMatchObject({
        reason: { code: 'conflict' },
      })
      await expect(createEndpoint()).rejects.toMatchObject({ code: 'conflict' })
      expect(
        await listOrganizationWebhooks.execute({
          principal: session(ownerId),
          input: { organizationId },
        })
      ).toHaveLength(10)
    })

    it('admits owners, admins and keys with webhooks:manage, and conceals everything else', async () => {
      const created = await createEndpoint(organizationKey(['webhooks:manage']))
      const foreign = await createOrganizationWebhook.execute({
        principal: session(otherOwnerId),
        input: {
          organizationId: otherOrganizationId,
          url: receiverUrl,
          eventTypes: ['workspace.member.added'],
        },
      })
      const list = (principal: Principal) =>
        listOrganizationWebhooks.execute({ principal, input: { organizationId } })

      await expect(list(organizationKey(['webhooks:manage']))).resolves.toHaveLength(1)
      const byAdmin = await createEndpoint(session(adminId))
      await expect(list(session(adminId))).resolves.toHaveLength(2)
      expect(
        await updateOrganizationWebhook.execute({
          principal: session(adminId),
          input: { organizationId, webhookId: byAdmin.id, description: 'Owned by an admin' },
        })
      ).toMatchObject({ description: 'Owned by an admin' })
      await expect(list(session(memberId))).rejects.toMatchObject({
        detailCode: 'ORGANIZATION_ADMIN_REQUIRED',
      })
      await expect(list(organizationKey(['workspaces:create']))).rejects.toMatchObject({
        code: 'not_found',
      })
      await expect(
        list(organizationKey(['webhooks:manage'], otherOrganizationId))
      ).rejects.toMatchObject({ code: 'not_found' })
      await expect(list(session(otherOwnerId))).rejects.toMatchObject({ code: 'not_found' })

      const owner = session(ownerId)
      const foreignEndpoint = { organizationId, webhookId: foreign.id }
      await expect(
        getOrganizationWebhook.execute({ principal: owner, input: foreignEndpoint })
      ).rejects.toMatchObject({ code: 'not_found' })
      await expect(
        updateOrganizationWebhook.execute({
          principal: owner,
          input: { ...foreignEndpoint, enabled: false },
        })
      ).rejects.toMatchObject({ code: 'not_found' })
      await expect(
        rotateOrganizationWebhookSecret.execute({ principal: owner, input: foreignEndpoint })
      ).rejects.toMatchObject({ code: 'not_found' })
      await expect(
        deleteOrganizationWebhook.execute({ principal: owner, input: foreignEndpoint })
      ).rejects.toMatchObject({ code: 'not_found' })
      await expect(
        listOrganizationWebhookDeliveries.execute({
          principal: owner,
          input: { ...foreignEndpoint, sortOrder: 'desc', limit: 10 },
        })
      ).rejects.toMatchObject({ code: 'not_found' })

      const { deliveryIds } = await emitAndFanOut()
      await expect(
        redeliverOrganizationWebhook.execute({
          principal: session(otherOwnerId),
          input: {
            organizationId: otherOrganizationId,
            webhookId: foreign.id,
            deliveryId: deliveryIds[0],
          },
        })
      ).rejects.toMatchObject({ code: 'not_found' })
      expect((await readEndpoint(foreign.id)).status).toBe('active')
      expect(await readEndpoint(created.id)).toBeDefined()
    })
  })

  describe('delivery', () => {
    it('signs every attempt and keeps the event id when a 500 is retried', async () => {
      const endpoint = await createEndpoint()
      respond = (response) => response.writeHead(500).end('unavailable')
      const { eventId, deliveryIds } = await emitAndFanOut()
      const [deliveryId] = deliveryIds

      expect(await attempt(deliveryId)).toBe('pending')
      const failed = await readDelivery(deliveryId)
      expect(failed).toMatchObject({
        status: 'pending',
        attempts: 1,
        lastResponseStatus: 500,
        lastError: 'The endpoint responded with HTTP 500',
      })
      const lastAttemptAt = failed.lastAttemptAt?.getTime() ?? 0
      expect(failed.nextAttemptAt?.getTime()).toBeGreaterThanOrEqual(lastAttemptAt + 47_000)
      expect(failed.nextAttemptAt?.getTime()).toBeLessThanOrEqual(lastAttemptAt + 73_000)
      expect((await readEndpoint(endpoint.id)).failingSince).not.toBeNull()

      respond = (response) => response.writeHead(204).end()
      expect(await attempt(deliveryId)).toBe('completed')
      expect(await readDelivery(deliveryId)).toMatchObject({
        status: 'succeeded',
        attempts: 2,
        lastResponseStatus: 204,
        lastError: null,
      })
      expect(await readEndpoint(endpoint.id)).toMatchObject({ failingSince: null })

      expect(received).toHaveLength(2)
      for (const request of received) {
        expect(request.headers).toMatchObject({
          'content-type': 'application/json',
          'x-sim-event-id': eventId,
          'x-sim-event-type': 'access_request.created',
          'x-sim-delivery-id': deliveryId,
          'x-sim-signature-version': 'v1',
          'idempotency-key': eventId,
        })
        expect(request.headers['x-sim-signature']).toMatch(
          new RegExp(`^t=${request.headers['x-sim-timestamp']},v1=[0-9a-f]{64}$`)
        )
        expect(verifiedSignatures(request, endpoint.secret)).toBe(1)
        expect(JSON.parse(request.body)).toMatchObject({
          id: eventId,
          type: 'access_request.created',
          organizationId,
          data: { accessRequest: { requesterId: memberId, status: 'pending' } },
        })
      }
      expect(received[1].body).toBe(received[0].body)
    })

    it('stops an attempt at 5 seconds however slowly the endpoint keeps sending', async () => {
      const endpoint = await createEndpoint()
      respond = (response) => {
        const socket = response.socket
        if (!socket) return
        socket.write('HTTP/1.1 200 OK\r\n')
        const trickle = setInterval(() => {
          if (socket.destroyed) clearInterval(trickle)
          else socket.write('X-Slow: 1\r\n')
        }, 500)
        setTimeout(() => clearInterval(trickle), 15_000)
      }
      const { deliveryIds } = await emitAndFanOut()

      const startedAt = Date.now()
      expect(await attempt(deliveryIds[0])).toBe('pending')
      expect(Date.now() - startedAt).toBeLessThan(8_000)
      expect(await readDelivery(deliveryIds[0])).toMatchObject({
        attempts: 1,
        lastError: 'The endpoint did not respond within 5 seconds',
      })
      expect((await readEndpoint(endpoint.id)).failingSince).not.toBeNull()
    }, 20_000)

    it('counts a DNS lookup that never answers as a failed attempt', async () => {
      const endpoint = await createEndpoint()
      const { deliveryIds } = await emitAndFanOut()
      await db
        .update(organizationWebhookEndpoint)
        .set({ url: `https://${HANGING_DNS_HOST}/sim-events` })
        .where(eq(organizationWebhookEndpoint.id, endpoint.id))

      const startedAt = Date.now()
      expect(await attempt(deliveryIds[0])).toBe('pending')
      expect(Date.now() - startedAt).toBeLessThan(8_000)
      expect(await readDelivery(deliveryIds[0])).toMatchObject({
        attempts: 1,
        lastError: 'The endpoint did not respond within 5 seconds',
      })
      expect((await readEndpoint(endpoint.id)).failingSince).not.toBeNull()
    }, 20_000)

    it('ignores the endpoint-state effect of an attempt made to a URL since replaced', async () => {
      const endpoint = await createEndpoint()
      respond = (response) => {
        setTimeout(() => response.writeHead(503).end(), 500)
      }
      const { deliveryIds } = await emitAndFanOut()

      const attempting = attempt(deliveryIds[0])
      await sleep(150)
      await db
        .update(organizationWebhookEndpoint)
        .set({ url: `${receiverUrl}/moved` })
        .where(eq(organizationWebhookEndpoint.id, endpoint.id))
      expect(await attempting).toBe('pending')

      expect(await readDelivery(deliveryIds[0])).toMatchObject({
        status: 'pending',
        attempts: 1,
        lastResponseStatus: 503,
      })
      expect((await readEndpoint(endpoint.id)).failingSince).toBeNull()
    })

    it('accepts a POST with no body to redeliver and to rotate the secret', async () => {
      const endpoint = await createEndpoint()
      const { deliveryIds } = await emitAndFanOut()
      await attempt(deliveryIds[0])
      const key = generateOrganizationApiKey()
      await db.insert(organizationApiKey).values({
        id: generateId(),
        organizationId,
        name: `Webhook routes ${generateId()}`,
        keyHash: hashApiKey(key),
        displayKey: 'sim_org_...',
        scopes: ['webhooks:manage'],
      })
      const post = (path: string) =>
        new NextRequest(`http://localhost:3000${path}`, {
          method: 'POST',
          headers: { 'x-api-key': key, 'x-forwarded-for': '127.0.0.1' },
        })
      const base = `/api/v2/organizations/${organizationId}/webhooks/${endpoint.id}`

      const redelivered = await redeliverRoute(
        post(`${base}/deliveries/${deliveryIds[0]}/redeliver`),
        {
          params: Promise.resolve({
            organizationId,
            webhookId: endpoint.id,
            deliveryId: deliveryIds[0],
          }),
        }
      )
      expect(redelivered.status).toBe(201)
      expect(await redelivered.json()).toMatchObject({
        data: { redeliveryOfId: deliveryIds[0], status: 'pending' },
      })
      const rotated = await rotateSecretRoute(post(`${base}/rotate-secret`), {
        params: Promise.resolve({ organizationId, webhookId: endpoint.id }),
      })
      expect(rotated.status).toBe(200)
    })

    it('leaves the delivery and endpoint untouched when the outbox aborts the attempt', async () => {
      const endpoint = await createEndpoint()
      respond = (response) => {
        setTimeout(() => response.writeHead(200).end(), 2_000)
      }
      const { deliveryIds } = await emitAndFanOut()
      const aborted = new AbortController()
      setTimeout(() => aborted.abort(new Error('lease lost')), 200)

      await expect(drainOrganizationWebhookEndpoint(endpoint.id, aborted.signal)).rejects.toThrow(
        'lease lost'
      )
      expect(await readDelivery(deliveryIds[0])).toMatchObject({
        status: 'pending',
        attempts: 0,
        lastError: null,
      })
      expect(await readEndpoint(endpoint.id)).toMatchObject({
        failingSince: null,
        drainLockedUntil: null,
      })
    })

    it('refuses an endpoint turned off without a reason', async () => {
      const endpoint = await createEndpoint()
      await expect(
        db
          .update(organizationWebhookEndpoint)
          .set({ status: 'disabled', disabledReason: null, disabledAt: new Date() })
          .where(eq(organizationWebhookEndpoint.id, endpoint.id))
      ).rejects.toMatchObject({
        cause: { constraint_name: 'organization_webhook_endpoint_disabled_state_check' },
      })
    })

    it('fans out nothing while the plan lacks webhooks, without turning endpoints off', async () => {
      const endpoint = await createEndpoint()
      const earlier = await emitAndFanOut()
      await attempt(earlier.deliveryIds[0])
      plan.entitled = false

      const eventId = await emitOrganizationWebhookEventTx(db, {
        organizationId,
        type: 'access_request.created',
        data: {
          accessRequest: {
            id: generateId(),
            requesterId: memberId,
            workspaceId: null,
            requestedFor: 'requester',
            target: { kind: 'usage_limit', id: 'member' },
            status: 'pending',
            filedBy: null,
            createdAt: new Date().toISOString(),
            expiresAt: null,
          },
        },
      })
      const fanOutId = `${ORGANIZATION_WEBHOOK_FANOUT_EVENT}:${eventId}`
      await db
        .update(outboxEvent)
        .set({ availableAt: new Date(Date.now() - 1_000) })
        .where(eq(outboxEvent.id, fanOutId))
      expect(await processOutboxEventById(fanOutId, organizationWebhookOutboxHandlers)).toBe(
        'completed'
      )
      expect(
        await db
          .select({ id: organizationWebhookDelivery.id })
          .from(organizationWebhookDelivery)
          .where(eq(organizationWebhookDelivery.eventId, eventId ?? ''))
      ).toEqual([])
      expect((await readEndpoint(endpoint.id)).status).toBe('active')
      await expect(createEndpoint()).rejects.toMatchObject({
        detailCode: 'ENTERPRISE_PLAN_REQUIRED',
      })
      await expect(
        updateOrganizationWebhook.execute({
          principal: session(ownerId),
          input: { organizationId, webhookId: endpoint.id, description: 'Renamed' },
        })
      ).rejects.toMatchObject({ detailCode: 'ENTERPRISE_PLAN_REQUIRED' })
      const update = (body: { enabled?: boolean; url?: string }) =>
        updateOrganizationWebhook.execute({
          principal: session(ownerId),
          input: { organizationId, webhookId: endpoint.id, ...body },
        })
      await expect(update({ url: `${receiverUrl}/moved` })).rejects.toMatchObject({
        detailCode: 'ENTERPRISE_PLAN_REQUIRED',
      })
      await expect(
        redeliverOrganizationWebhook.execute({
          principal: session(ownerId),
          input: { organizationId, webhookId: endpoint.id, deliveryId: earlier.deliveryIds[0] },
        })
      ).rejects.toMatchObject({ detailCode: 'ENTERPRISE_PLAN_REQUIRED' })
      expect(
        await rotateOrganizationWebhookSecret.execute({
          principal: session(ownerId),
          input: { organizationId, webhookId: endpoint.id },
        })
      ).toMatchObject({ secret: expect.stringMatching(/^whsec_/) })
      expect(await update({ enabled: false })).toMatchObject({ enabled: false })
      await expect(update({ enabled: true })).rejects.toMatchObject({
        detailCode: 'ENTERPRISE_PLAN_REQUIRED',
      })

      plan.entitled = true
      await update({ enabled: true })
      expect((await emitAndFanOut()).deliveryIds).toHaveLength(1)
    })

    it('gives a dead endpoint one attempt per wake however long its queue', async () => {
      const endpoint = await createEndpoint()
      respond = (response) => response.writeHead(503).end()
      const queue: string[] = []
      for (let index = 0; index < 4; index++) queue.push((await emitAndFanOut()).deliveryIds[0])
      const [head, ...behind] = queue

      expect(await drain(endpoint.id)).toBe('pending')
      expect(received).toHaveLength(1)
      await makeDue([head])
      expect(await drain(endpoint.id)).toBe('pending')
      expect(received).toHaveLength(2)

      expect(received.map(({ headers }) => headers['x-sim-delivery-id'])).toEqual([head, head])
      expect((await readDelivery(head)).attempts).toBe(2)
      for (const id of behind) {
        expect(await readDelivery(id)).toMatchObject({ status: 'pending', attempts: 0 })
      }
      const [row] = await pendingDrains(endpoint.id)
      expect(row.attempts).toBe(0)
      expect(row.availableAt.getTime()).toBeGreaterThan(Date.now() + 40_000)
    })

    it('drains the whole backlog in order once the endpoint recovers', async () => {
      const endpoint = await createEndpoint()
      respond = (response) => response.writeHead(503).end()
      const queue: string[] = []
      for (let index = 0; index < 4; index++) queue.push((await emitAndFanOut()).deliveryIds[0])
      expect(await drain(endpoint.id)).toBe('pending')

      respond = (response) => response.writeHead(200).end()
      await makeDue([queue[0]])
      expect(await drain(endpoint.id)).toBe('completed')

      expect(received.slice(1).map(({ headers }) => headers['x-sim-delivery-id'])).toEqual(queue)
      for (const id of queue) expect((await readDelivery(id)).status).toBe('succeeded')
      expect((await readEndpoint(endpoint.id)).failingSince).toBeNull()
    })

    it("sends a failing endpoint's backlog on the next run once its URL is changed", async () => {
      const endpoint = await createEndpoint(session(ownerId), `${receiverUrl}/broken`)
      respond = (response) =>
        response.writeHead(response.req.url?.endsWith('/broken') ? 503 : 200).end()
      const queue = [(await emitAndFanOut()).deliveryIds[0], (await emitAndFanOut()).deliveryIds[0]]
      expect(await drain(endpoint.id)).toBe('pending')
      const later = new Date(Date.now() + 4 * HOUR_MS)
      await db
        .update(organizationWebhookDelivery)
        .set({ nextAttemptAt: later })
        .where(eq(organizationWebhookDelivery.id, queue[0]))
      const [waiting] = await pendingDrains(endpoint.id)
      await db.update(outboxEvent).set({ availableAt: later }).where(eq(outboxEvent.id, waiting.id))

      await updateOrganizationWebhook.execute({
        principal: session(ownerId),
        input: { organizationId, webhookId: endpoint.id, url: receiverUrl },
      })

      expect((await readEndpoint(endpoint.id)).failingSince).toBeNull()
      const [restarted] = await pendingDrains(endpoint.id)
      expect(restarted.id).toBe(waiting.id)
      expect(restarted.availableAt.getTime()).toBeLessThanOrEqual(Date.now())
      expect(await processOutboxEventById(restarted.id, organizationWebhookOutboxHandlers)).toBe(
        'completed'
      )
      for (const id of queue) expect((await readDelivery(id)).status).toBe('succeeded')
      expect(received.slice(1).map(({ headers }) => headers['x-sim-delivery-id'])).toEqual(queue)
    })

    it('stops sending once the endpoint is turned off during a run', async () => {
      const endpoint = await createEndpoint()
      respond = (response) => {
        setTimeout(() => response.writeHead(200).end(), 300)
      }
      const queue: string[] = []
      for (let index = 0; index < 3; index++) queue.push((await emitAndFanOut()).deliveryIds[0])

      const draining = drain(endpoint.id)
      await receivedAtLeast(1)
      await updateOrganizationWebhook.execute({
        principal: session(ownerId),
        input: { organizationId, webhookId: endpoint.id, enabled: false },
      })
      expect(await draining).toBe('completed')

      expect(received).toHaveLength(1)
      expect((await readDelivery(queue[0])).status).toBe('succeeded')
      for (const id of queue.slice(1)) {
        expect(await readDelivery(id)).toMatchObject({ status: 'cancelled', attempts: 0 })
      }
    })

    it('sends the rest of a run to the new URL once it changes mid-run', async () => {
      const endpoint = await createEndpoint()
      respond = (response) => {
        setTimeout(() => response.writeHead(200).end(), 300)
      }
      const queue: string[] = []
      for (let index = 0; index < 3; index++) queue.push((await emitAndFanOut()).deliveryIds[0])

      const draining = drain(endpoint.id)
      await receivedAtLeast(1)
      await updateOrganizationWebhook.execute({
        principal: session(ownerId),
        input: { organizationId, webhookId: endpoint.id, url: `${receiverUrl}/moved` },
      })
      await draining
      respond = (response) => response.writeHead(200).end()
      await drain(endpoint.id)

      expect(received.map(({ path }) => path)).toEqual([
        '/sim-events',
        '/sim-events/moved',
        '/sim-events/moved',
      ])
      expect(received.map(({ headers }) => headers['x-sim-delivery-id'])).toEqual(queue)
      for (const id of queue) expect((await readDelivery(id)).status).toBe('succeeded')
    })

    it('keeps the queue due when its URL changes during a failing attempt', async () => {
      const endpoint = await createEndpoint(session(ownerId), `${receiverUrl}/broken`)
      respond = (response) => {
        const failing = response.req.url?.endsWith('/broken')
        setTimeout(() => response.writeHead(failing ? 503 : 200).end(), failing ? 300 : 0)
      }
      const queue = [(await emitAndFanOut()).deliveryIds[0], (await emitAndFanOut()).deliveryIds[0]]

      const draining = drain(endpoint.id)
      await receivedAtLeast(1)
      await updateOrganizationWebhook.execute({
        principal: session(ownerId),
        input: { organizationId, webhookId: endpoint.id, url: receiverUrl },
      })
      await draining

      const head = await readDelivery(queue[0])
      expect(head).toMatchObject({ status: 'pending', attempts: 1, lastResponseStatus: 503 })
      expect(head.nextAttemptAt?.getTime()).toBeLessThanOrEqual(Date.now())
      expect((await readEndpoint(endpoint.id)).failingSince).toBeNull()
      const drains = await pendingDrains(endpoint.id)
      expect(drains.length).toBeGreaterThan(0)
      for (const row of drains) {
        expect(row.availableAt.getTime()).toBeLessThanOrEqual(Date.now() + 2_000)
      }

      await drain(endpoint.id)
      for (const id of queue) expect((await readDelivery(id)).status).toBe('succeeded')
      expect(received.slice(1).map(({ path }) => path)).toEqual(['/sim-events', '/sim-events'])
    })

    it('sends events in the order they happened even when fanned out in reverse', async () => {
      const endpoint = await createEndpoint()
      const first = await emitEvent()
      await sleep(5)
      const second = await emitEvent()
      await fanOutOrganizationWebhookEvent(second)
      await fanOutOrganizationWebhookEvent(first)

      expect(await drain(endpoint.id)).toBe('completed')
      expect(received.map(({ headers }) => headers['x-sim-event-id'])).toEqual([first, second])
    })

    it('delivers on the next run after a failing endpoint is turned off and on again', async () => {
      const endpoint = await createEndpoint()
      respond = (response) => response.writeHead(503).end()
      await emitAndFanOut()
      expect(await drain(endpoint.id)).toBe('pending')
      const [waiting] = await pendingDrains(endpoint.id)
      await db
        .update(outboxEvent)
        .set({ availableAt: new Date(Date.now() + 4 * HOUR_MS) })
        .where(eq(outboxEvent.id, waiting.id))
      const update = (enabled: boolean) =>
        updateOrganizationWebhook.execute({
          principal: session(ownerId),
          input: { organizationId, webhookId: endpoint.id, enabled },
        })
      await update(false)
      await update(true)

      respond = (response) => response.writeHead(200).end()
      const { deliveryIds } = await emitAndFanOut()
      const drains = await pendingDrains(endpoint.id)
      expect(drains).toHaveLength(1)
      expect(drains[0].availableAt.getTime()).toBeLessThanOrEqual(Date.now())
      expect(await processOutboxEventById(drains[0].id, organizationWebhookOutboxHandlers)).toBe(
        'completed'
      )
      expect((await readDelivery(deliveryIds[0])).status).toBe('succeeded')
    })

    it("resets the drain row's attempt budget after a run that returns cleanly", async () => {
      const endpoint = await createEndpoint()
      respond = (response) => response.writeHead(503).end()
      await emitAndFanOut()
      const [row] = await pendingDrains(endpoint.id)
      await db.update(outboxEvent).set({ attempts: 7 }).where(eq(outboxEvent.id, row.id))

      expect(await drain(endpoint.id)).toBe('pending')
      const [after] = await pendingDrains(endpoint.id)
      expect(after).toMatchObject({ id: row.id, attempts: 0 })
    })

    it('merges a drain that finds the endpoint leased into another pending drain', async () => {
      const endpoint = await createEndpoint()
      const { deliveryIds } = await emitAndFanOut()
      const [first] = await pendingDrains(endpoint.id)
      const secondId = await enqueueOutboxEvent(db, ORGANIZATION_WEBHOOK_DRAIN_EVENT, {
        endpointId: endpoint.id,
      })
      await db
        .update(organizationWebhookEndpoint)
        .set({ drainLockedUntil: new Date(Date.now() + 60_000) })
        .where(eq(organizationWebhookEndpoint.id, endpoint.id))
      await db
        .update(outboxEvent)
        .set({ availableAt: new Date(Date.now() - 1_000) })
        .where(eq(outboxEvent.id, first.id))

      expect(await processOutboxEventById(first.id, organizationWebhookOutboxHandlers)).toBe(
        'completed'
      )
      expect((await pendingDrains(endpoint.id)).map(({ id }) => id)).toEqual([secondId])
      expect(received).toHaveLength(0)

      await db
        .update(organizationWebhookEndpoint)
        .set({ drainLockedUntil: null })
        .where(eq(organizationWebhookEndpoint.id, endpoint.id))
      expect(await drain(endpoint.id)).toBe('completed')
      expect((await readDelivery(deliveryIds[0])).status).toBe('succeeded')
    })

    it('gives no delivery to an endpoint that unsubscribes while fan-out waits for its lock', async () => {
      const endpoint = await createEndpoint()
      const eventId = await emitEvent()
      const changed = createDeferred<void>()
      const release = createDeferred<void>()
      const unsubscribing = db.transaction(async (tx) => {
        await tx
          .update(organizationWebhookEndpoint)
          .set({ eventTypes: ['workspace.member.added'] })
          .where(eq(organizationWebhookEndpoint.id, endpoint.id))
        changed.resolve()
        await release.promise
      })
      await changed.promise

      const fanningOut = fanOutOrganizationWebhookEvent(eventId)
      await sleep(200)
      release.resolve()
      await unsubscribing

      expect(await fanningOut).toBe(0)
      expect(
        await db
          .select({ id: organizationWebhookDelivery.id })
          .from(organizationWebhookDelivery)
          .where(eq(organizationWebhookDelivery.eventId, eventId))
      ).toEqual([])
    })

    it('never sends a delivery from two drains running at once', async () => {
      const endpoint = await createEndpoint()
      respond = (response) => {
        setTimeout(() => response.writeHead(200).end(), 200)
      }
      for (let index = 0; index < 3; index++) await emitAndFanOut()

      const outcomes = await Promise.all([
        drainOrganizationWebhookEndpoint(endpoint.id, new AbortController().signal),
        drainOrganizationWebhookEndpoint(endpoint.id, new AbortController().signal),
      ])

      expect(outcomes.map(({ kind }) => kind).sort()).toEqual(['done', 'wait'])
      const sent = received.map(({ headers }) => headers['x-sim-delivery-id'])
      expect(sent).toHaveLength(3)
      expect(new Set(sent).size).toBe(3)
      expect((await readEndpoint(endpoint.id)).drainLockedUntil).toBeNull()
    })

    it('fails only the deliveries whose 24 hours have passed and sends the rest', async () => {
      const endpoint = await createEndpoint()
      const expired = (await emitAndFanOut()).deliveryIds[0]
      const live = (await emitAndFanOut()).deliveryIds[0]
      await db
        .update(organizationWebhookDelivery)
        .set({ expiresAt: new Date(Date.now() - 1_000) })
        .where(eq(organizationWebhookDelivery.id, expired))

      expect(await drain(endpoint.id)).toBe('completed')
      expect(await readDelivery(expired)).toMatchObject({ status: 'failed', attempts: 0 })
      expect((await readDelivery(live)).status).toBe('succeeded')
      expect(received.map(({ headers }) => headers['x-sim-delivery-id'])).toEqual([live])
    })

    it('yields the worker when a run uses its time and continues where it stopped', async () => {
      const endpoint = await createEndpoint()
      const queue = [(await emitAndFanOut()).deliveryIds[0], (await emitAndFanOut()).deliveryIds[0]]
      vi.useFakeTimers({ toFake: ['Date'] })
      try {
        respond = (response) => {
          vi.setSystemTime(Date.now() + 50_000)
          response.writeHead(200).end()
        }
        expect(await drain(endpoint.id)).toBe('pending')
      } finally {
        vi.useRealTimers()
      }
      expect(received).toHaveLength(1)
      expect((await readDelivery(queue[1])).status).toBe('pending')
      const [row] = await pendingDrains(endpoint.id)
      expect(row.attempts).toBe(0)

      respond = (response) => response.writeHead(200).end()
      expect(await drain(endpoint.id)).toBe('completed')
      expect(received.map(({ headers }) => headers['x-sim-delivery-id'])).toEqual(queue)
    })

    it('counts a redirect as a failed attempt without following it', async () => {
      await createEndpoint()
      respond = (response) =>
        response.writeHead(302, { Location: `${receiverUrl}/elsewhere` }).end()
      const { deliveryIds } = await emitAndFanOut()

      expect(await attempt(deliveryIds[0])).toBe('pending')
      expect(received).toHaveLength(1)
      expect(await readDelivery(deliveryIds[0])).toMatchObject({
        status: 'pending',
        attempts: 1,
        lastError: expect.stringContaining('redirect'),
      })
    })

    it('fails a delivery whose 24 hours have passed without sending it', async () => {
      await createEndpoint()
      const { deliveryIds } = await emitAndFanOut()
      await db
        .update(organizationWebhookDelivery)
        .set({ expiresAt: new Date(Date.now() - 1_000) })
        .where(eq(organizationWebhookDelivery.id, deliveryIds[0]))

      expect(await attempt(deliveryIds[0])).toBe('completed')
      expect(received).toHaveLength(0)
      expect(await readDelivery(deliveryIds[0])).toMatchObject({ status: 'failed', attempts: 0 })
    })

    it('gives a delivery failing late in its window a last attempt at the end of it', async () => {
      const endpoint = await createEndpoint()
      respond = (response) => response.writeHead(500).end('unavailable')
      const { deliveryIds } = await emitAndFanOut()
      const [deliveryId] = deliveryIds
      const expiresAt = new Date(Date.now() + 3 * HOUR_MS)
      await db
        .update(organizationWebhookDelivery)
        .set({ attempts: 6, expiresAt })
        .where(eq(organizationWebhookDelivery.id, deliveryId))

      expect(await attempt(deliveryId)).toBe('pending')
      expect(await readDelivery(deliveryId)).toMatchObject({
        status: 'pending',
        attempts: 7,
        nextAttemptAt: new Date(expiresAt.getTime() - 60_000),
      })
      const [wake] = await pendingDrains(endpoint.id)
      expect(wake.availableAt.getTime()).toBeLessThanOrEqual(expiresAt.getTime() - 59_000)

      await db
        .update(organizationWebhookDelivery)
        .set({ expiresAt: new Date(Date.now() + 30_000) })
        .where(eq(organizationWebhookDelivery.id, deliveryId))
      expect(await attempt(deliveryId)).toBe('pending')
      const last = await readDelivery(deliveryId)
      expect(last).toMatchObject({ status: 'pending', attempts: 8 })
      expect(last.nextAttemptAt).toEqual(last.expiresAt)

      respond = (response) => response.writeHead(200).end()
      await db
        .update(organizationWebhookDelivery)
        .set({ expiresAt: new Date(Date.now() - 1_000) })
        .where(eq(organizationWebhookDelivery.id, deliveryId))
      expect(await drain(endpoint.id)).toBe('completed')
      expect(await readDelivery(deliveryId)).toMatchObject({ status: 'failed', attempts: 8 })
      expect(received).toHaveLength(2)
    })

    it('turns off an endpoint failing for 72 hours, cancels its queue and queues one notice', async () => {
      const endpoint = await createEndpoint()
      respond = (response) => response.writeHead(503).end()
      const first = await emitAndFanOut()
      const second = await emitAndFanOut()
      const third = await emitAndFanOut()
      await db
        .update(organizationWebhookEndpoint)
        .set({
          failingSince: new Date(Date.now() - 73 * HOUR_MS),
          lastFailureAt: new Date(Date.now() - 4 * HOUR_MS),
        })
        .where(eq(organizationWebhookEndpoint.id, endpoint.id))

      expect(await drain(endpoint.id)).toBe('completed')

      expect(await readEndpoint(endpoint.id)).toMatchObject({
        status: 'disabled',
        disabledReason: 'failing',
      })
      const notices = await db
        .select({ id: outboxEvent.id })
        .from(outboxEvent)
        .where(
          like(outboxEvent.id, `${ORGANIZATION_WEBHOOK_DISABLED_NOTICE_EVENT}:${endpoint.id}:%`)
        )
      expect(notices).toHaveLength(1)
      expect((await readDelivery(first.deliveryIds[0])).status).toBe('cancelled')
      for (const { deliveryIds } of [second, third]) {
        expect(await readDelivery(deliveryIds[0])).toMatchObject({
          status: 'cancelled',
          attempts: 0,
        })
      }
      expect(received).toHaveLength(1)
    })

    it('starts a new 72 hours for the first failure after days with nothing to deliver', async () => {
      const endpoint = await createEndpoint()
      respond = (response) => response.writeHead(503).end()
      const [expiring] = (await emitAndFanOut()).deliveryIds
      await failThroughWindow(expiring)
      expect((await readDelivery(expiring)).status).toBe('failed')
      await elapse(endpoint.id, 49 * HOUR_MS)

      const [next] = (await emitAndFanOut()).deliveryIds
      const attemptedFrom = Date.now()
      expect(await attempt(next)).toBe('pending')

      const after = await readEndpoint(endpoint.id)
      expect(after).toMatchObject({ status: 'active', disabledReason: null })
      expect(after.failingSince?.getTime()).toBeGreaterThanOrEqual(attemptedFrom - 1_000)
    })

    it('turns off a dead endpoint after 72 hours of failures spread over events a day apart', async () => {
      const endpoint = await createEndpoint()
      respond = (response) => response.writeHead(503).end()
      // An event every 25 hours, each retried every 3 hours through its 24: the longest gap
      // between failures is 4 hours, and the 72nd hour falls in the fourth event's first attempt.
      for (let event = 0; event < 3; event++) {
        await failThroughWindow((await emitAndFanOut()).deliveryIds[0])
        await elapse(endpoint.id, HOUR_MS)
      }
      expect((await readEndpoint(endpoint.id)).status).toBe('active')

      const [last] = (await emitAndFanOut()).deliveryIds
      expect(await attempt(last)).toBe('completed')

      expect(await readEndpoint(endpoint.id)).toMatchObject({
        status: 'disabled',
        disabledReason: 'failing',
      })
      expect(await readDelivery(last)).toMatchObject({ status: 'cancelled', attempts: 1 })
    })

    it('continues a failure streak across a 5-hour gap between failures, and restarts it after a 6-hour one', async () => {
      const endpoint = await createEndpoint()
      respond = (response) => response.writeHead(503).end()
      const [deliveryId] = (await emitAndFanOut()).deliveryIds
      expect(await attempt(deliveryId)).toBe('pending')
      const started = (await readEndpoint(endpoint.id)).failingSince
      if (!started) throw new Error('The failed attempt did not start a failure streak')

      await elapse(endpoint.id, 5 * HOUR_MS)
      expect(await attempt(deliveryId)).toBe('pending')
      expect((await readEndpoint(endpoint.id)).failingSince).toEqual(
        new Date(started.getTime() - 5 * HOUR_MS)
      )

      await elapse(endpoint.id, 6 * HOUR_MS)
      const attemptedFrom = Date.now()
      expect(await attempt(deliveryId)).toBe('pending')
      const restarted = (await readEndpoint(endpoint.id)).failingSince
      expect(restarted?.getTime()).toBeGreaterThanOrEqual(attemptedFrom - 1_000)
    })

    it('continues a streak recorded before the previous failure time was kept', async () => {
      const endpoint = await createEndpoint()
      respond = (response) => response.writeHead(503).end()
      await emitAndFanOut()
      await db
        .update(organizationWebhookEndpoint)
        .set({ failingSince: new Date(Date.now() - 73 * HOUR_MS), lastFailureAt: null })
        .where(eq(organizationWebhookEndpoint.id, endpoint.id))

      expect(await drain(endpoint.id)).toBe('completed')

      expect(await readEndpoint(endpoint.id)).toMatchObject({
        status: 'disabled',
        disabledReason: 'failing',
      })
    })

    it('prunes events past 30 days with their deliveries, keeping any still pending in its window', async () => {
      await createEndpoint()
      const settled = await emitAndFanOut()
      await attempt(settled.deliveryIds[0])
      const pending = await emitAndFanOut()
      const stuck = await emitAndFanOut()
      const recentStuck = await emitAndFanOut()
      const events = [settled, pending, stuck, recentStuck].map(({ eventId }) => eventId)
      await db
        .update(organizationWebhookEvent)
        .set({ createdAt: new Date(Date.now() - 31 * 24 * HOUR_MS) })
        .where(inArray(organizationWebhookEvent.id, events.slice(0, 3)))
      await db
        .update(organizationWebhookDelivery)
        .set({ expiresAt: new Date(Date.now() - HOUR_MS) })
        .where(
          inArray(organizationWebhookDelivery.id, [
            stuck.deliveryIds[0],
            recentStuck.deliveryIds[0],
          ])
        )

      await pruneOrganizationWebhookHistory()

      const remaining = await db
        .select({ id: organizationWebhookEvent.id })
        .from(organizationWebhookEvent)
        .where(inArray(organizationWebhookEvent.id, events))
      expect(remaining.map(({ id }) => id).sort()).toEqual(
        [pending.eventId, recentStuck.eventId].sort()
      )
      expect(await readDelivery(settled.deliveryIds[0])).toBeUndefined()
      expect(await readDelivery(stuck.deliveryIds[0])).toBeUndefined()
      expect((await readDelivery(pending.deliveryIds[0])).status).toBe('pending')
      expect((await readDelivery(recentStuck.deliveryIds[0])).status).toBe('pending')
      await drain((await readDelivery(recentStuck.deliveryIds[0])).endpointId)
      expect((await readDelivery(recentStuck.deliveryIds[0])).status).toBe('failed')
    })

    it('prunes deletable old events behind a full batch of old events still in use', async () => {
      const endpoint = await createEndpoint()
      const heldAt = new Date(Date.now() - 40 * 24 * HOUR_MS)
      const held = Array.from({ length: 1_000 }, () => `evt_${generateId().replaceAll('-', '')}`)
      await db.insert(organizationWebhookEvent).values(
        held.map((id) => ({
          id,
          organizationId,
          type: 'access_request.created',
          payload: {},
          createdAt: heldAt,
        }))
      )
      await db.insert(organizationWebhookDelivery).values(
        held.map((eventId) => ({
          id: generateId(),
          eventId,
          endpointId: endpoint.id,
          organizationId,
          eventCreatedAt: heldAt,
          status: 'pending' as const,
          nextAttemptAt: new Date(),
          expiresAt: new Date(Date.now() + HOUR_MS),
          redeliveryOfId: null,
        }))
      )
      const deletable = `evt_${generateId().replaceAll('-', '')}`
      await db.insert(organizationWebhookEvent).values({
        id: deletable,
        organizationId,
        type: 'access_request.created',
        payload: {},
        createdAt: new Date(Date.now() - 31 * 24 * HOUR_MS),
      })

      await pruneOrganizationWebhookHistory()

      const [deletableLeft] = await db
        .select({ id: organizationWebhookEvent.id })
        .from(organizationWebhookEvent)
        .where(eq(organizationWebhookEvent.id, deletable))
      expect(deletableLeft).toBeUndefined()
      const [{ heldLeft }] = await db
        .select({ heldLeft: sql<number>`count(*)::int` })
        .from(organizationWebhookEvent)
        .where(inArray(organizationWebhookEvent.id, held))
      expect(heldLeft).toBe(1_000)
    })

    it('emails every owner and admin once when an endpoint is turned off, page by page', async () => {
      const endpoint = await createEndpoint()
      const adminIds = Array.from({ length: 55 }, () => generateId())
      const now = new Date()
      await db.insert(user).values(
        adminIds.map((id) => ({
          id,
          name: 'Webhook notice admin',
          email: `${id}@webhook-delivery.test`,
          emailVerified: true,
          createdAt: now,
          updatedAt: now,
        }))
      )
      try {
        await db
          .insert(member)
          .values(
            adminIds.map((userId) => ({ id: generateId(), organizationId, userId, role: 'admin' }))
          )
        const disabledAt = new Date()
        await db
          .update(organizationWebhookEndpoint)
          .set({ status: 'disabled', disabledReason: 'failing', disabledAt })
          .where(eq(organizationWebhookEndpoint.id, endpoint.id))
        const noticeId = `${ORGANIZATION_WEBHOOK_DISABLED_NOTICE_EVENT}:${endpoint.id}:${disabledAt.getTime()}`
        await db.insert(outboxEvent).values({
          id: noticeId,
          eventType: ORGANIZATION_WEBHOOK_DISABLED_NOTICE_EVENT,
          payload: { endpointId: endpoint.id, disabledAt: disabledAt.toISOString() },
        })
        emailMailerMockFns.mockHasEmailService.mockReturnValue(true)
        emailMailerMockFns.mockSendEmail.mockResolvedValue({ success: true, message: 'sent' })

        let outcome = ''
        for (let run = 0; run < 5 && outcome !== 'completed'; run++) {
          await db
            .update(outboxEvent)
            .set({ availableAt: new Date(Date.now() - 1_000) })
            .where(eq(outboxEvent.id, noticeId))
          outcome = await processOutboxEventById(noticeId, organizationWebhookOutboxHandlers)
        }

        expect(outcome).toBe('completed')
        const recipients = emailMailerMockFns.mockSendEmail.mock.calls.map(([email]) => email.to)
        expect(recipients).toHaveLength(57)
        expect(new Set(recipients)).toEqual(
          new Set([ownerId, adminId, ...adminIds].map((id) => `${id}@webhook-delivery.test`))
        )
      } finally {
        emailMailerMockFns.mockHasEmailService.mockReset()
        emailMailerMockFns.mockSendEmail.mockReset()
        await db
          .delete(outboxEvent)
          .where(
            like(outboxEvent.id, `${ORGANIZATION_WEBHOOK_DISABLED_NOTICE_EVENT}:${endpoint.id}:%`)
          )
        await db.delete(user).where(inArray(user.id, adminIds))
      }
    })

    it('signs with both secrets after a rotation until the previous one is expired', async () => {
      const endpoint = await createEndpoint()
      const rotated = await rotateOrganizationWebhookSecret.execute({
        principal: organizationKey(['webhooks:manage']),
        input: { organizationId, webhookId: endpoint.id },
      })
      expect(rotated.secret).not.toBe(endpoint.secret)
      expect(rotated.previousSecretExpiresAt).not.toBeNull()

      await attempt((await emitAndFanOut()).deliveryIds[0])
      expect(signatureCount(received[0])).toBe(2)
      expect(verifiedSignatures(received[0], rotated.secret)).toBe(1)
      expect(verifiedSignatures(received[0], endpoint.secret)).toBe(1)

      const expired = await rotateOrganizationWebhookSecret.execute({
        principal: session(ownerId),
        input: { organizationId, webhookId: endpoint.id, expirePreviousNow: true },
      })
      expect(expired.previousSecretExpiresAt).toBeNull()

      await db
        .update(organizationWebhookEndpoint)
        .set({
          previousEncryptedSecret: (await readEndpoint(endpoint.id)).encryptedSecret,
          previousSecretExpiresAt: new Date(Date.now() - 1_000),
        })
        .where(eq(organizationWebhookEndpoint.id, endpoint.id))
      expect(
        await getOrganizationWebhook.execute({
          principal: session(ownerId),
          input: { organizationId, webhookId: endpoint.id },
        })
      ).toMatchObject({ previousSecretExpiresAt: null })
      await attempt((await emitAndFanOut()).deliveryIds[0])
      expect(signatureCount(received[1])).toBe(1)
      expect(verifiedSignatures(received[1], expired.secret)).toBe(1)
    })

    it('redelivers with the same event id, but not while one is pending or the endpoint is off', async () => {
      const endpoint = await createEndpoint()
      const { eventId, deliveryIds } = await emitAndFanOut()
      await attempt(deliveryIds[0])
      const redeliver = (deliveryId: string) =>
        redeliverOrganizationWebhook.execute({
          principal: session(ownerId),
          input: { organizationId, webhookId: endpoint.id, deliveryId },
        })

      const again = await redeliver(deliveryIds[0])
      expect(again).toMatchObject({
        eventId,
        status: 'pending',
        attempts: 0,
        redeliveryOfId: deliveryIds[0],
      })
      expect(new Date(again.expiresAt).getTime()).toBeGreaterThan(Date.now() + 23 * HOUR_MS)
      await expect(redeliver(deliveryIds[0])).rejects.toMatchObject({ code: 'conflict' })
      expect(await pendingDrains(endpoint.id)).toHaveLength(1)

      expect(await drain(endpoint.id)).toBe('completed')
      expect(received.map(({ headers }) => headers['x-sim-event-id'])).toEqual([eventId, eventId])
      expect(received.map(({ headers }) => headers['x-sim-delivery-id'])).toEqual([
        deliveryIds[0],
        again.id,
      ])

      const page = await listOrganizationWebhookDeliveries.execute({
        principal: session(ownerId),
        input: { organizationId, webhookId: endpoint.id, sortOrder: 'desc', limit: 1 },
      })
      expect(page.data.map(({ id }) => id)).toEqual([again.id])
      expect(page.nextCursorKeys).not.toBeNull()

      await updateOrganizationWebhook.execute({
        principal: session(ownerId),
        input: { organizationId, webhookId: endpoint.id, enabled: false },
      })
      await expect(redeliver(deliveryIds[0])).rejects.toMatchObject({ code: 'conflict' })
    })

    it('cancels pending deliveries when turned off, and clears the failure state when turned on', async () => {
      const endpoint = await createEndpoint()
      const { deliveryIds } = await emitAndFanOut()
      await db
        .update(organizationWebhookEndpoint)
        .set({ failingSince: new Date(Date.now() - HOUR_MS) })
        .where(eq(organizationWebhookEndpoint.id, endpoint.id))
      const update = (enabled: boolean) =>
        updateOrganizationWebhook.execute({
          principal: session(ownerId),
          input: { organizationId, webhookId: endpoint.id, enabled },
        })

      expect(await update(false)).toMatchObject({ enabled: false, disabledReason: 'manual' })
      expect((await readDelivery(deliveryIds[0])).status).toBe('cancelled')
      expect(await attempt(deliveryIds[0])).toBe('completed')
      expect(received).toHaveLength(0)

      expect(await update(true)).toMatchObject({
        enabled: true,
        disabledReason: null,
        disabledAt: null,
        failingSince: null,
      })
      const stored = await readEndpoint(endpoint.id)
      expect(stored).toMatchObject({ status: 'active', failingSince: null })
      expect(await pendingDrains(endpoint.id)).toHaveLength(1)
      expect(
        await db
          .select({ id: organizationWebhookDelivery.id })
          .from(organizationWebhookDelivery)
          .where(
            and(
              eq(organizationWebhookDelivery.endpointId, endpoint.id),
              eq(organizationWebhookDelivery.status, 'pending')
            )
          )
      ).toEqual([])
    })
  })
})
