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
import { emailMailerMock, emailMailerMockFns } from '@sim/testing/mocks/email-mailer.mock'
import { sleep } from '@sim/utils/helpers'
import { generateId } from '@sim/utils/id'
import { and, eq, inArray, like } from 'drizzle-orm'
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
import { processOutboxEventById } from '@/lib/core/outbox/service'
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
import { attemptOrganizationWebhookDelivery } from '@/lib/organization-webhooks/deliveries'
import { emitOrganizationWebhookEventTx } from '@/lib/organization-webhooks/emit'
import {
  ORGANIZATION_WEBHOOK_DELIVER_EVENT,
  ORGANIZATION_WEBHOOK_DISABLED_NOTICE_EVENT,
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
  headers: IncomingHttpHeaders
  body: string
}

const received: ReceivedRequest[] = []
let respond: (response: ServerResponse) => void = (response) => response.writeHead(200).end()
const receiver = createServer(async (request, response) => {
  let body = ''
  for await (const chunk of request) body += chunk
  received.push({ headers: request.headers, body })
  respond(response)
})
let receiverUrl = ''

/** The `v1` signatures in a `Sim-Signature` header that verify against `secret`. */
function verifiedSignatures(request: ReceivedRequest, secret: string): number {
  const parts = String(request.headers['sim-signature']).split(',')
  const timestamp = parts.find((part) => part.startsWith('t='))?.slice(2)
  const expected = createHmac('sha256', secret).update(`${timestamp}.${request.body}`).digest('hex')
  return parts.filter((part) => part === `v1=${expected}`).length
}

function signatureCount(request: ReceivedRequest): number {
  return String(request.headers['sim-signature'])
    .split(',')
    .filter((part) => part.startsWith('v1=')).length
}

function createEndpoint(principal: Principal = session(ownerId), url = receiverUrl) {
  return createOrganizationWebhook.execute({
    principal,
    input: { organizationId, url, eventTypes: ['access_request.created'] },
  })
}

/** Emits an event and fans it out; returns the delivery to each subscribed endpoint. */
async function emitAndFanOut(): Promise<{ eventId: string; deliveryIds: string[] }> {
  const eventId = await emitOrganizationWebhookEventTx(db, {
    organizationId,
    type: 'access_request.created',
    data: {
      accessRequest: {
        id: generateId(),
        requesterId: memberId,
        workspaceId: null,
        target: { kind: 'usage_limit', id: 'member' },
        status: 'pending',
        createdAt: new Date().toISOString(),
      },
    },
  })
  if (!eventId) throw new Error('No endpoint subscribed to the fixture event')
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

/** Runs the delivery's outbox row now, whatever backoff it was given. */
async function attempt(deliveryId: string) {
  const id = `${ORGANIZATION_WEBHOOK_DELIVER_EVENT}:${deliveryId}`
  await db
    .update(outboxEvent)
    .set({ availableAt: new Date(Date.now() - 1_000) })
    .where(eq(outboxEvent.id, id))
  return processOutboxEventById(id, organizationWebhookOutboxHandlers)
}

/** Ages the endpoint's last failure past the one-minute window in which it holds deliveries back. */
async function outlastProbeInterval(webhookId: string) {
  await db
    .update(organizationWebhookEndpoint)
    .set({ lastFailureAt: new Date(Date.now() - 2 * 60_000) })
    .where(eq(organizationWebhookEndpoint.id, webhookId))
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
    const deliveries = await db
      .select({ id: organizationWebhookDelivery.id })
      .from(organizationWebhookDelivery)
      .where(inArray(organizationWebhookDelivery.organizationId, organizationIds))
    const endpoints = await db
      .select({ id: organizationWebhookEndpoint.id })
      .from(organizationWebhookEndpoint)
      .where(inArray(organizationWebhookEndpoint.organizationId, organizationIds))
    const outboxIds = [
      ...events.map(({ id }) => `${ORGANIZATION_WEBHOOK_FANOUT_EVENT}:${id}`),
      ...deliveries.map(({ id }) => `${ORGANIZATION_WEBHOOK_DELIVER_EVENT}:${id}`),
    ]
    if (outboxIds.length) await db.delete(outboxEvent).where(inArray(outboxEvent.id, outboxIds))
    for (const { id } of endpoints) {
      await db
        .delete(outboxEvent)
        .where(like(outboxEvent.id, `${ORGANIZATION_WEBHOOK_DISABLED_NOTICE_EVENT}:${id}:%`))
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
      await outlastProbeInterval(endpoint.id)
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
          'sim-event-id': eventId,
          'sim-event-type': 'access_request.created',
          'sim-delivery-id': deliveryId,
        })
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

    it('sends one attempt a minute to a failing endpoint and holds the rest without spending them', async () => {
      const endpoint = await createEndpoint()
      respond = (response) => response.writeHead(503).end()
      const deliveries = [await emitAndFanOut(), await emitAndFanOut(), await emitAndFanOut()].map(
        ({ deliveryIds }) => deliveryIds[0]
      )

      expect(await attempt(deliveries[0])).toBe('pending')
      for (const id of deliveries.slice(1)) expect(await attempt(id)).toBe('pending')
      expect(received).toHaveLength(1)
      for (const id of deliveries.slice(1)) {
        const held = await readDelivery(id)
        expect(held).toMatchObject({ status: 'pending', attempts: 0, lastAttemptAt: null })
        expect(held.nextAttemptAt?.getTime()).toBeGreaterThan(Date.now() + 40_000)
        const [outboxRow] = await db
          .select({ attempts: outboxEvent.attempts })
          .from(outboxEvent)
          .where(eq(outboxEvent.id, `${ORGANIZATION_WEBHOOK_DELIVER_EVENT}:${id}`))
        expect(outboxRow.attempts).toBe(0)
      }

      await outlastProbeInterval(endpoint.id)
      expect(await attempt(deliveries[1])).toBe('pending')
      expect(received).toHaveLength(1)
      expect(await attempt(deliveries[0])).toBe('pending')
      expect(received).toHaveLength(2)
      expect((await readDelivery(deliveries[0])).attempts).toBe(2)
      expect((await readDelivery(deliveries[1])).attempts).toBe(0)
    })

    it('probes every minute through the oldest delivery and holds the rest longer as failure persists', async () => {
      const endpoint = await createEndpoint()
      respond = (response) => response.writeHead(503).end()
      const [probe, ...others] = [
        await emitAndFanOut(),
        await emitAndFanOut(),
        await emitAndFanOut(),
      ].map(({ deliveryIds }) => deliveryIds[0])
      await db
        .update(organizationWebhookDelivery)
        .set({ attempts: 5 })
        .where(eq(organizationWebhookDelivery.id, probe))
      await db
        .update(organizationWebhookEndpoint)
        .set({
          failingSince: new Date(Date.now() - 90 * 60_000),
          lastFailureAt: new Date(Date.now() - 10_000),
        })
        .where(eq(organizationWebhookEndpoint.id, endpoint.id))

      for (const id of [probe, ...others]) expect(await attempt(id)).toBe('pending')
      expect(received).toHaveLength(0)
      expect((await readDelivery(probe)).nextAttemptAt?.getTime()).toBeLessThan(Date.now() + 80_000)
      for (const id of others) {
        expect((await readDelivery(id)).nextAttemptAt?.getTime()).toBeGreaterThan(
          Date.now() + 45 * 60_000
        )
      }

      await outlastProbeInterval(endpoint.id)
      expect(await attempt(probe)).toBe('pending')
      expect(received).toHaveLength(1)
      const probed = await readDelivery(probe)
      expect(probed.attempts).toBe(6)
      expect(probed.nextAttemptAt?.getTime()).toBeLessThan(Date.now() + 80_000)
      const [probeOutboxRow] = await db
        .select({ attempts: outboxEvent.attempts })
        .from(outboxEvent)
        .where(eq(outboxEvent.id, `${ORGANIZATION_WEBHOOK_DELIVER_EVENT}:${probe}`))
      expect(probeOutboxRow.attempts).toBe(0)
    })

    it('lets exactly one of several concurrent attempts probe a failing endpoint', async () => {
      const endpoint = await createEndpoint()
      respond = (response) => response.writeHead(503).end()
      const deliveries = [await emitAndFanOut(), await emitAndFanOut(), await emitAndFanOut()].map(
        ({ deliveryIds }) => deliveryIds[0]
      )
      await db
        .update(organizationWebhookEndpoint)
        .set({
          failingSince: new Date(Date.now() - 10 * 60_000),
          lastFailureAt: new Date(Date.now() - 2 * 60_000),
        })
        .where(eq(organizationWebhookEndpoint.id, endpoint.id))

      expect(await Promise.all(deliveries.map((id) => attempt(id)))).toEqual([
        'pending',
        'pending',
        'pending',
      ])
      expect(received).toHaveLength(1)
      expect(received[0].headers['sim-delivery-id']).toBe(deliveries[0])
      const attempts = await Promise.all(
        deliveries.map(async (id) => (await readDelivery(id)).attempts)
      )
      expect(attempts).toEqual([1, 0, 0])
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
      expect(await readEndpoint(endpoint.id)).toMatchObject({
        failingSince: null,
        lastFailureAt: null,
      })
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

    it('resumes held deliveries when a success clears a failure recorded during its request', async () => {
      const endpoint = await createEndpoint()
      const [current, ...held] = [
        await emitAndFanOut(),
        await emitAndFanOut(),
        await emitAndFanOut(),
      ].map(({ deliveryIds }) => deliveryIds[0])
      const later = new Date(Date.now() + 3 * HOUR_MS)
      await db
        .update(organizationWebhookDelivery)
        .set({ nextAttemptAt: later })
        .where(inArray(organizationWebhookDelivery.id, held))
      await db
        .update(outboxEvent)
        .set({ availableAt: later })
        .where(
          inArray(
            outboxEvent.id,
            held.map((id) => `${ORGANIZATION_WEBHOOK_DELIVER_EVENT}:${id}`)
          )
        )
      respond = (response) => {
        setTimeout(() => response.writeHead(200).end(), 500)
      }

      const attempting = attempt(current)
      await sleep(150)
      await db
        .update(organizationWebhookEndpoint)
        .set({ failingSince: new Date(), lastFailureAt: new Date() })
        .where(eq(organizationWebhookEndpoint.id, endpoint.id))
      expect(await attempting).toBe('completed')

      expect(await readEndpoint(endpoint.id)).toMatchObject({
        failingSince: null,
        lastFailureAt: null,
      })
      for (const id of held) {
        expect((await readDelivery(id)).nextAttemptAt?.getTime()).toBeLessThanOrEqual(Date.now())
      }
    })

    it('sends every held delivery once the probe succeeds', async () => {
      const endpoint = await createEndpoint()
      const [probe, ...held] = [
        await emitAndFanOut(),
        await emitAndFanOut(),
        await emitAndFanOut(),
      ].map(({ deliveryIds }) => deliveryIds[0])
      const later = new Date(Date.now() + 3 * HOUR_MS)
      await db
        .update(organizationWebhookDelivery)
        .set({ nextAttemptAt: later })
        .where(inArray(organizationWebhookDelivery.id, held))
      await db
        .update(outboxEvent)
        .set({ availableAt: later })
        .where(
          inArray(
            outboxEvent.id,
            held.map((id) => `${ORGANIZATION_WEBHOOK_DELIVER_EVENT}:${id}`)
          )
        )
      await db
        .update(organizationWebhookEndpoint)
        .set({
          failingSince: new Date(Date.now() - 10 * 60_000),
          lastFailureAt: new Date(Date.now() - 2 * 60_000),
        })
        .where(eq(organizationWebhookEndpoint.id, endpoint.id))

      expect(
        await processOutboxEventById(
          `${ORGANIZATION_WEBHOOK_DELIVER_EVENT}:${probe}`,
          organizationWebhookOutboxHandlers
        )
      ).toBe('completed')
      expect((await readEndpoint(endpoint.id)).failingSince).toBeNull()
      for (const id of held) {
        expect((await readDelivery(id)).nextAttemptAt?.getTime()).toBeLessThanOrEqual(Date.now())
        const [row] = await db
          .select({ availableAt: outboxEvent.availableAt })
          .from(outboxEvent)
          .where(eq(outboxEvent.id, `${ORGANIZATION_WEBHOOK_DELIVER_EVENT}:${id}`))
        expect(row.availableAt.getTime()).toBeLessThanOrEqual(Date.now())
      }
    })

    it('hands the probe to the next delivery when the probe expires while the endpoint is failing', async () => {
      const endpoint = await createEndpoint()
      const [probe, next] = [await emitAndFanOut(), await emitAndFanOut()].map(
        ({ deliveryIds }) => deliveryIds[0]
      )
      const later = new Date(Date.now() + 3 * HOUR_MS)
      await db
        .update(organizationWebhookDelivery)
        .set({ nextAttemptAt: later })
        .where(eq(organizationWebhookDelivery.id, next))
      await db
        .update(outboxEvent)
        .set({ availableAt: later })
        .where(eq(outboxEvent.id, `${ORGANIZATION_WEBHOOK_DELIVER_EVENT}:${next}`))
      await db
        .update(organizationWebhookDelivery)
        .set({ expiresAt: new Date(Date.now() - 1_000) })
        .where(eq(organizationWebhookDelivery.id, probe))
      await db
        .update(organizationWebhookEndpoint)
        .set({
          failingSince: new Date(Date.now() - 10 * 60_000),
          lastFailureAt: new Date(Date.now() - 2 * 60_000),
        })
        .where(eq(organizationWebhookEndpoint.id, endpoint.id))

      expect(await attempt(probe)).toBe('completed')
      expect((await readDelivery(probe)).status).toBe('failed')
      const dueBy = Date.now() + 61_000
      expect((await readDelivery(next)).nextAttemptAt?.getTime()).toBeLessThanOrEqual(dueBy)
      const [row] = await db
        .select({ availableAt: outboxEvent.availableAt })
        .from(outboxEvent)
        .where(eq(outboxEvent.id, `${ORGANIZATION_WEBHOOK_DELIVER_EVENT}:${next}`))
      expect(row.availableAt.getTime()).toBeLessThanOrEqual(dueBy)
    })

    it('leaves the delivery and endpoint untouched when the outbox aborts the attempt', async () => {
      const endpoint = await createEndpoint()
      respond = (response) => {
        setTimeout(() => response.writeHead(200).end(), 2_000)
      }
      const { deliveryIds } = await emitAndFanOut()
      const aborted = new AbortController()
      setTimeout(() => aborted.abort(new Error('lease lost')), 200)

      await expect(
        attemptOrganizationWebhookDelivery(deliveryIds[0], aborted.signal)
      ).rejects.toThrow('lease lost')
      expect(await readDelivery(deliveryIds[0])).toMatchObject({
        status: 'pending',
        attempts: 0,
        lastError: null,
      })
      expect((await readEndpoint(endpoint.id)).failingSince).toBeNull()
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
            target: { kind: 'usage_limit', id: 'member' },
            status: 'pending',
            createdAt: new Date().toISOString(),
          },
        },
      })
      expect(
        await processOutboxEventById(
          `${ORGANIZATION_WEBHOOK_FANOUT_EVENT}:${eventId}`,
          organizationWebhookOutboxHandlers
        )
      ).toBe('completed')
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

    it('turns off an endpoint failing for 72 hours exactly once under concurrent attempts', async () => {
      const endpoint = await createEndpoint()
      respond = (response) => response.writeHead(503).end()
      const first = await emitAndFanOut()
      const second = await emitAndFanOut()
      const third = await emitAndFanOut()
      await db
        .update(organizationWebhookEndpoint)
        .set({
          failingSince: new Date(Date.now() - 73 * HOUR_MS),
          lastFailureAt: new Date(Date.now() - HOUR_MS),
        })
        .where(eq(organizationWebhookEndpoint.id, endpoint.id))

      await Promise.all([attempt(first.deliveryIds[0]), attempt(second.deliveryIds[0])])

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
      for (const { deliveryIds } of [first, second, third]) {
        expect((await readDelivery(deliveryIds[0])).status).toBe('cancelled')
      }
      expect(await attempt(third.deliveryIds[0])).toBe('completed')
      expect(received).toHaveLength(1)
    })

    it('starts a new failing run after a quiet gap instead of turning the endpoint off', async () => {
      const endpoint = await createEndpoint()
      respond = (response) => response.writeHead(503).end()
      const { deliveryIds } = await emitAndFanOut()
      await db
        .update(organizationWebhookEndpoint)
        .set({
          failingSince: new Date(Date.now() - 100 * HOUR_MS),
          lastFailureAt: new Date(Date.now() - 76 * HOUR_MS),
        })
        .where(eq(organizationWebhookEndpoint.id, endpoint.id))

      expect(await attempt(deliveryIds[0])).toBe('pending')
      const stored = await readEndpoint(endpoint.id)
      expect(stored.status).toBe('active')
      expect(Date.now() - (stored.failingSince?.getTime() ?? 0)).toBeLessThan(60_000)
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
      expect((await readDelivery(recentStuck.deliveryIds[0])).status).toBe('failed')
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

      await attempt(again.id)
      expect(received.map(({ headers }) => headers['sim-event-id'])).toEqual([eventId, eventId])
      expect(received.map(({ headers }) => headers['sim-delivery-id'])).toEqual([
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
