import { jsonResponse, queueTableRows, schemaMock } from '@sim/testing'
import { authOAuthUtilsMock, authOAuthUtilsMockFns } from '@sim/testing/mocks/auth-oauth-utils.mock'
import { NextRequest } from 'next/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { mockOutboundFetch } = vi.hoisted(() => ({ mockOutboundFetch: vi.fn() }))
vi.mock('@/lib/core/network/outbound-fetch.server', () => ({ outboundFetch: mockOutboundFetch }))
vi.mock('@/lib/oauth/credential-service', () => authOAuthUtilsMock)

import { IdempotencyService } from '@/lib/core/idempotency/service'
import { getNotificationUrl } from '@/lib/webhooks/provider-subscription-utils'
import { WebhookDeploymentConfigurationError } from '@/lib/webhooks/providers/errors'
import { oktaHandler } from '@/lib/webhooks/providers/okta'

function defined<T>(value: T | undefined, name: string): T {
  if (value === undefined) throw new Error(`oktaHandler.${name} is not implemented`)
  return value
}

const verifyAuth = defined(oktaHandler.verifyAuth, 'verifyAuth')
const handleChallenge = defined(oktaHandler.handleChallenge, 'handleChallenge')
const matchEvent = defined(oktaHandler.matchEvent, 'matchEvent')
const formatInput = defined(oktaHandler.formatInput, 'formatInput')
const createSubscription = defined(oktaHandler.createSubscription, 'createSubscription')
const deleteSubscription = defined(oktaHandler.deleteSubscription, 'deleteSubscription')

interface FakeHook {
  id: string
  status: 'ACTIVE' | 'INACTIVE'
  verificationStatus: 'VERIFIED' | 'UNVERIFIED'
  channel: { config: { uri: string } }
  secret?: string
}

/** Okta's event hook API, including its rule that only inactive hooks can be deleted. */
let hooks: FakeHook[]

function seedHooks(count: number, status: FakeHook['status'] = 'ACTIVE') {
  for (let i = 0; i < count; i++) {
    hooks.push({
      id: `seed-${i}`,
      status,
      verificationStatus: 'VERIFIED',
      channel: { config: { uri: `https://elsewhere.test/${i}` } },
    })
  }
}

beforeEach(() => {
  hooks = []
  authOAuthUtilsMockFns.mockResolveOAuthAccountId.mockResolvedValue({
    credentialType: 'service_account',
    providerId: 'okta-service-account',
  })
  authOAuthUtilsMockFns.mockResolveServiceAccountToken.mockResolvedValue({
    accessToken: 'okta-token',
    domain: 'dev-123456.okta.com',
  })
  mockOutboundFetch.mockImplementation(
    async (url: string, init: { method: string; body?: string }) => {
      const path = new URL(url).pathname
      const [, , , , hookId, , action] = path.split('/')
      const hook = hooks.find((candidate) => candidate.id === hookId)
      if (init.method === 'GET') return jsonResponse(hooks)
      if (init.method === 'POST' && !hookId) {
        const request = JSON.parse(init.body ?? '{}')
        const created: FakeHook = {
          id: `who${hooks.length + 1}`,
          status: 'ACTIVE',
          verificationStatus: 'UNVERIFIED',
          channel: { config: { uri: request.channel.config.uri } },
          secret: request.channel.config.authScheme.value,
        }
        hooks.push(created)
        return jsonResponse(created)
      }
      if (!hook) return jsonResponse({ errorSummary: 'Not found' }, 404)
      if (init.method === 'POST' && action === 'deactivate') {
        hook.status = 'INACTIVE'
        return jsonResponse(hook)
      }
      if (init.method === 'DELETE') {
        if (hook.status === 'ACTIVE') {
          return jsonResponse({ errorSummary: 'Only inactive event hooks can be deleted' }, 400)
        }
        hooks = hooks.filter((candidate) => candidate !== hook)
        return new Response(null, { status: 204 })
      }
      return jsonResponse({ errorSummary: 'Unexpected request' }, 500)
    }
  )
})

function webhookRow(config: Record<string, unknown> = {}) {
  return {
    id: 'wh-1',
    path: 'okta-path',
    providerConfig: { triggerId: 'okta_user_deactivated', credentialId: 'cred-1', ...config },
  }
}

function subscriptionContext(config: Record<string, unknown> = {}) {
  return {
    webhook: webhookRow(config),
    workflow: {},
    userId: 'user-1',
    requestId: 'req-1',
    request: new NextRequest('https://sim.test/api/workflows/deploy'),
  }
}

function deliveryRequest(headers: Record<string, string>) {
  return new NextRequest('https://sim.test/api/webhooks/trigger/okta-path', {
    method: 'POST',
    headers,
  })
}

function authContext(headers: Record<string, string>, providerConfig: Record<string, unknown>) {
  return {
    webhook: { id: 'wh-1' },
    workflow: { id: 'wf-1' },
    request: deliveryRequest(headers),
    rawBody: '{}',
    requestId: 'req-1',
    providerConfig,
  }
}

function delivery(eventId: string, events: Record<string, unknown>[]) {
  return {
    eventType: 'com.okta.event_hook',
    eventId,
    eventTime: '2026-12-12T10:00:00.000Z',
    data: { events },
  }
}

const deactivation = {
  uuid: 'evt-deactivate',
  eventType: 'user.lifecycle.deactivate',
  published: '2026-12-12T09:59:58.000Z',
  displayMessage: 'Deactivate Okta user',
  actor: { id: '00uadmin', type: 'User', alternateId: 'admin@example.com', displayName: 'Admin' },
  outcome: { result: 'SUCCESS' },
  target: [{ id: '00ujohn', type: 'User', alternateId: 'john@example.com', displayName: 'John' }],
}

const groupAdd = {
  uuid: 'evt-group-add',
  eventType: 'group.user_membership.add',
  published: '2026-12-12T09:59:59.000Z',
  displayMessage: 'Add user to group membership',
  actor: { id: '00uadmin', type: 'User', alternateId: 'admin@example.com', displayName: 'Admin' },
  outcome: { result: 'SUCCESS' },
  target: [
    { id: '00ujane', type: 'User', alternateId: 'jane@example.com', displayName: 'Jane' },
    { id: '00gsales', type: 'UserGroup', alternateId: 'unknown', displayName: 'Sales' },
  ],
}

describe('Okta event hook authorization', () => {
  it('rejects a delivery with a different secret', () => {
    const response = verifyAuth(
      authContext({ authorization: 'secret-xyz' }, { webhookSecret: 'secret-abc' })
    ) as Response
    expect(response.status).toBe(401)
  })

  it('rejects a delivery with no Authorization header', () => {
    const response = verifyAuth(authContext({}, { webhookSecret: 'secret-abc' })) as Response
    expect(response.status).toBe(401)
  })

  it('rejects every delivery when no secret was stored', () => {
    const response = verifyAuth(authContext({ authorization: 'anything' }, {})) as Response
    expect(response.status).toBe(401)
  })
})

describe('Okta one-time verification', () => {
  function verificationRequest(headers: Record<string, string>) {
    return new NextRequest('https://sim.test/api/webhooks/trigger/okta-path', { headers })
  }

  it('echoes the challenge as {"verification": value} on a path holding an Okta webhook', async () => {
    queueTableRows(schemaMock.webhook, [{ id: 'wh-1' }])
    const response = (await handleChallenge(
      {},
      verificationRequest({ 'x-okta-verification-challenge': 'challenge-123' }),
      'req-1',
      'okta-path'
    )) as Response
    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toEqual({ verification: 'challenge-123' })
  })

  it('leaves the request alone on a path with no Okta webhook', async () => {
    queueTableRows(schemaMock.webhook, [])
    const response = await handleChallenge(
      {},
      verificationRequest({ 'x-okta-verification-challenge': 'challenge-123' }),
      'req-1',
      'other-path'
    )
    expect(response).toBeNull()
  })

  it('leaves a request without the challenge header alone', async () => {
    queueTableRows(schemaMock.webhook, [{ id: 'wh-1' }])
    const response = await handleChallenge({}, verificationRequest({}), 'req-1', 'okta-path')
    expect(response).toBeNull()
  })
})

describe('Okta duplicate deliveries', () => {
  it('gives a retried delivery the same idempotency key, so it runs once', () => {
    const first = IdempotencyService.createWebhookIdempotencyKey(
      'wh-1',
      {},
      delivery('delivery-1', [deactivation, groupAdd]),
      'okta'
    )
    const retry = IdempotencyService.createWebhookIdempotencyKey(
      'wh-1',
      {},
      delivery('delivery-1', [groupAdd, deactivation]),
      'okta'
    )
    expect(retry).toBe(first)
  })

  it('gives different deliveries different keys', () => {
    const first = IdempotencyService.createWebhookIdempotencyKey(
      'wh-1',
      {},
      delivery('delivery-1', [deactivation]),
      'okta'
    )
    const second = IdempotencyService.createWebhookIdempotencyKey(
      'wh-1',
      {},
      delivery('delivery-2', [deactivation]),
      'okta'
    )
    expect(second).not.toBe(first)
  })
})

describe('Okta batched deliveries', () => {
  it('runs only for the events the trigger subscribed to and describes the first of them', async () => {
    const body = delivery('delivery-1', [deactivation, groupAdd])
    const providerConfig = { triggerId: 'okta_user_added_to_group' }
    expect(
      matchEvent({
        webhook: {},
        workflow: {},
        body,
        request: deliveryRequest({}),
        requestId: 'req-1',
        providerConfig,
      })
    ).toBe(true)

    const { input } = await formatInput({
      webhook: { providerConfig },
      workflow: { id: 'wf-1', userId: 'user-1' },
      body,
      headers: {},
      query: {},
      method: 'POST',
      requestId: 'req-1',
    })
    expect(input).toMatchObject({
      eventId: 'delivery-1',
      eventType: 'group.user_membership.add',
      user: { id: '00ujane', alternateId: 'jane@example.com' },
      group: { id: '00gsales', displayName: 'Sales' },
      eventCount: 1,
      events: [groupAdd],
    })
  })

  it('describes the earliest event when Okta delivers them out of order', async () => {
    const earlier = { ...deactivation, uuid: 'evt-earlier', published: '2026-12-12T09:59:50.000Z' }
    const later = {
      ...deactivation,
      uuid: 'evt-later',
      published: '2026-12-12T09:59:58.000Z',
      target: [{ id: '00umary', type: 'User', alternateId: 'mary@example.com' }],
    }
    const providerConfig = { triggerId: 'okta_user_deactivated' }
    const { input } = await formatInput({
      webhook: { providerConfig },
      workflow: { id: 'wf-1', userId: 'user-1' },
      body: delivery('delivery-1', [later, earlier]),
      headers: {},
      query: {},
      method: 'POST',
      requestId: 'req-1',
    })
    expect(input).toMatchObject({
      uuid: 'evt-earlier',
      user: { id: '00ujohn' },
      eventCount: 2,
      events: [earlier, later],
    })
  })

  it('reports the locked user, whom Okta sends as the actor of an untargeted lock event', async () => {
    const lock = {
      uuid: 'evt-lock',
      eventType: 'user.account.lock',
      published: '2026-12-12T09:59:58.000Z',
      displayMessage: 'Max sign in attempts exceeded',
      actor: { id: '00ujohn', type: 'User', alternateId: 'john@example.com', displayName: 'John' },
      outcome: { result: 'SUCCESS', reason: 'LOCKED_OUT' },
      target: null,
    }
    const providerConfig = { triggerId: 'okta_user_locked' }
    const { input } = await formatInput({
      webhook: { providerConfig },
      workflow: { id: 'wf-1', userId: 'user-1' },
      body: delivery('delivery-1', [lock]),
      headers: {},
      query: {},
      method: 'POST',
      requestId: 'req-1',
    })
    expect(input).toMatchObject({
      user: { id: '00ujohn', alternateId: 'john@example.com', displayName: 'John' },
    })
  })

  it('reports the unlocked user, not the admin, on an admin unlock', async () => {
    const unlock = {
      uuid: 'evt-unlock',
      eventType: 'user.account.unlock_by_admin',
      published: '2026-12-12T09:59:58.000Z',
      displayMessage: 'Unlock user account by admin',
      actor: {
        id: '00uadmin',
        type: 'User',
        alternateId: 'admin@example.com',
        displayName: 'Admin',
      },
      outcome: { result: 'SUCCESS' },
      target: [
        { id: '00ujohn', type: 'User', alternateId: 'john@example.com', displayName: 'John' },
      ],
    }
    const providerConfig = { triggerId: 'okta_user_unlocked_by_admin' }
    const { input } = await formatInput({
      webhook: { providerConfig },
      workflow: { id: 'wf-1', userId: 'user-1' },
      body: delivery('delivery-1', [unlock]),
      headers: {},
      query: {},
      method: 'POST',
      requestId: 'req-1',
    })
    expect(input).toMatchObject({
      actor: { id: '00uadmin' },
      user: { id: '00ujohn', alternateId: 'john@example.com' },
    })
  })

  it('skips a delivery with none of the subscribed events', () => {
    expect(
      matchEvent({
        webhook: {},
        workflow: {},
        body: delivery('delivery-1', [groupAdd]),
        request: deliveryRequest({}),
        requestId: 'req-1',
        providerConfig: { triggerId: 'okta_user_deactivated' },
      })
    ).toBe(false)
  })
})

describe('Okta event hook registration', () => {
  it('registers a hook whose deliveries pass authorization with the stored secret', async () => {
    const result = await createSubscription(subscriptionContext())
    const updates = result?.providerConfigUpdates ?? {}
    const [created] = hooks

    expect(updates.externalId).toBe(created.id)
    expect(updates.subscriptionActivationPending).toBe(true)
    expect(
      verifyAuth(
        authContext(
          { authorization: created.secret ?? '' },
          { webhookSecret: updates.webhookSecret }
        )
      )
    ).toBeNull()
  })

  it('refuses clearly, without creating a hook, when the org already has 25 active hooks', async () => {
    seedHooks(25)
    await expect(createSubscription(subscriptionContext())).rejects.toThrow(
      WebhookDeploymentConfigurationError
    )
    await expect(createSubscription(subscriptionContext())).rejects.toThrow(
      /at most 25 active event hooks/
    )
    expect(hooks).toHaveLength(25)
  })

  it('lets a redeploy replace its own hook when the org is at 25', async () => {
    seedHooks(24)
    hooks.push({
      id: 'previous',
      status: 'ACTIVE',
      verificationStatus: 'VERIFIED',
      channel: {
        config: { uri: `${getNotificationUrl({ path: 'okta-path' })}?registration=wh-0` },
      },
    })
    await createSubscription(subscriptionContext())
    expect(hooks).toHaveLength(26)
  })

  it('counts its own hooks that are still waiting for verification', async () => {
    seedHooks(24)
    await createSubscription(subscriptionContext())
    const second = subscriptionContext()
    await expect(
      createSubscription({
        ...second,
        webhook: { ...second.webhook, id: 'wh-2', path: 'other-okta-path' },
      })
    ).rejects.toThrow(/at most 25 active event hooks/)
    expect(hooks).toHaveLength(25)
  })

  it('does not count inactive hooks toward the limit', async () => {
    seedHooks(25, 'INACTIVE')
    await createSubscription(subscriptionContext())
    expect(hooks).toHaveLength(26)
  })

  it('refuses clearly when the org has more hooks than Sim can read', async () => {
    seedHooks(1)
    hooks[0].channel.config.uri = `https://elsewhere.test/${'x'.repeat(5 * 1024 * 1024)}`
    await expect(createSubscription(subscriptionContext())).rejects.toThrow(
      WebhookDeploymentConfigurationError
    )
    expect(hooks).toHaveLength(1)
  })

  it('refuses a credential that is not a saved Okta API token', async () => {
    authOAuthUtilsMockFns.mockResolveOAuthAccountId.mockResolvedValue({
      credentialType: 'service_account',
      providerId: 'monaco-service-account',
    })
    await expect(createSubscription(subscriptionContext())).rejects.toThrow(
      WebhookDeploymentConfigurationError
    )
    expect(mockOutboundFetch).not.toHaveBeenCalled()
  })

  it('deactivates the hook before deleting it, since Okta deletes only inactive hooks', async () => {
    const result = await createSubscription(subscriptionContext())
    await deleteSubscription({
      webhook: webhookRow(result?.providerConfigUpdates),
      workflow: {},
      requestId: 'req-1',
      strict: true,
    })
    expect(hooks).toHaveLength(0)
  })

  it('finds and removes a hook whose ID was never stored, leaving other hooks alone', async () => {
    seedHooks(1)
    await createSubscription(subscriptionContext())
    await deleteSubscription({
      webhook: webhookRow(),
      workflow: {},
      requestId: 'req-1',
      strict: true,
    })
    expect(hooks.map((hook) => hook.id)).toEqual(['seed-0'])
  })
})
