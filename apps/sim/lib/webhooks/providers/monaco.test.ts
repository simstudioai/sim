import { hmacSha256Hex } from '@sim/security/hmac'
import { createMockRequest } from '@sim/testing/mocks/request.mock'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { mockOutboundFetch, mockGetToken } = vi.hoisted(() => ({
  mockOutboundFetch: vi.fn(),
  mockGetToken: vi.fn(),
}))
vi.mock('@/lib/core/network/outbound-fetch.server', () => ({ outboundFetch: mockOutboundFetch }))
vi.mock('@/lib/webhooks/provider-subscription-utils', () => ({
  getNotificationUrl: (webhook: { path: string }) =>
    `https://sim.test/api/webhooks/trigger/${webhook.path}`,
  getProviderConfig: (webhook: { providerConfig: Record<string, unknown> }) =>
    webhook.providerConfig,
  getServiceAccountAccessToken: mockGetToken,
}))

import { WebhookDeploymentConfigurationError } from '@/lib/webhooks/providers/errors'
import { monacoHandler } from '@/lib/webhooks/providers/monaco'

/** The worked example in Monaco's "Create a Webhook Subscription" reference. */
const DOC = {
  secret: 'whsec_example_do_not_use',
  timestamp: 1758592800,
  nonce: '9f1c2d3e4a5b6c7d8e9f0a1b2c3d4e5f',
  org: '0199a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b',
  digest: '332e46bb14f0ff163229727cc402bfafd65f7da946070374fcc53f711eebfc71',
  body: '{"id":"01994f2c-7a10-7b3e-9d21-6f0a5c8e1234","event":"deal.stage_changed","version":7,"occurred_at":"2026-09-23T04:40:00Z","data":{}}',
}
const DOC_SIGNATURE = `t=${DOC.timestamp},n=${DOC.nonce},v1=${DOC.digest}`

interface FakeSubscription {
  id: string
  url: string
  request: Record<string, unknown>
}

/** Monaco's subscription API, including its one-active-subscription-per-URL rule. */
let subscriptions: FakeSubscription[]
let nextId: number

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status })

beforeEach(() => {
  subscriptions = []
  nextId = 1
  mockGetToken.mockResolvedValue('mks_test')
  mockOutboundFetch.mockImplementation(
    async (url: string, init: { method: string; body?: string }) => {
      if (init.method === 'GET') return json(200, { data: subscriptions })
      if (init.method === 'DELETE') {
        const id = url.split('/').pop()
        if (!subscriptions.some((subscription) => subscription.id === id)) {
          return json(422, { error: { code: 'not_found', message: 'No such subscription' } })
        }
        subscriptions = subscriptions.filter((subscription) => subscription.id !== id)
        return new Response(null, { status: 204 })
      }
      const request = JSON.parse(init.body ?? '{}')
      if (subscriptions.some((subscription) => subscription.url === request.url)) {
        return json(409, { error: { code: 'duplicate_subscription_url', message: 'In use' } })
      }
      const id = `sub-${nextId++}`
      subscriptions.push({ id, url: request.url, request })
      return json(201, { data: { id, secret: `whsec_${id}` } })
    }
  )
})

afterEach(() => {
  vi.useRealTimers()
})

function webhookRow(id: string, config: Record<string, unknown> = {}) {
  return {
    id,
    path: 'path-1',
    providerConfig: { triggerId: 'monaco_deal_created', credentialId: 'cred-1', ...config },
  }
}

const create = (webhook: Record<string, unknown>) =>
  monacoHandler.createSubscription?.({
    webhook,
    workflow: {},
    userId: 'u1',
    requestId: 'r1',
    request: createMockRequest('POST', {}),
  })

const remove = (webhook: Record<string, unknown>) =>
  monacoHandler.deleteSubscription?.({ webhook, workflow: {}, requestId: 'r1', strict: true })

async function verify(overrides: {
  body?: string
  signature?: string
  org?: string
  secret?: string
}) {
  const { body, signature, org, secret } = {
    body: DOC.body,
    signature: DOC_SIGNATURE,
    org: DOC.org,
    secret: DOC.secret,
    ...overrides,
  }
  const response = await monacoHandler.verifyAuth?.({
    request: createMockRequest(
      'POST',
      {},
      { 'x-monaco-signature': signature, 'x-monaco-org': org }
    ),
    rawBody: body,
    requestId: 'r1',
    providerConfig: { webhookSecret: secret },
    webhook: {},
    workflow: {},
  })
  return response?.status ?? 'accepted'
}

describe('monacoHandler.verifyAuth', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: DOC.timestamp * 1000 })
  })

  it("accepts Monaco's published signature example", async () => {
    expect(await verify({})).toBe('accepted')
  })

  it.each([
    ['a tampered body', { body: DOC.body.replace('"version":7', '"version":8') }],
    ['another organization', { org: 'another-org' }],
    ['another secret', { secret: 'whsec_other' }],
    ['no stored secret', { secret: '' }],
    ['a malformed signature', { signature: DOC.digest }],
    [
      'a correctly signed non-numeric timestamp',
      {
        signature: `t=now,n=${DOC.nonce},v1=${hmacSha256Hex(`now.${DOC.nonce}.${DOC.org}.${DOC.body}`, DOC.secret)}`,
      },
    ],
  ])('rejects %s', async (_case, overrides) => {
    expect(await verify(overrides)).toBe(401)
  })

  it('rejects a valid signature older than five minutes', async () => {
    vi.setSystemTime((DOC.timestamp + 301) * 1000)
    expect(await verify({})).toBe(401)
  })
})

describe('monacoHandler.matchEvent', () => {
  it.each([
    ['monaco_deal_won', 'deal.won', true],
    ['monaco_deal_won', 'deal.created', false],
    ['monaco_deal_won', 'webhook.test', false],
    ['monaco_unknown', 'deal.won', false],
  ])('%s receiving %s matches: %s', async (triggerId, event, expected) => {
    const matched = await monacoHandler.matchEvent?.({
      webhook: {},
      workflow: {},
      body: { event },
      request: createMockRequest('POST', {}),
      requestId: 'r1',
      providerConfig: { triggerId },
    })
    expect(matched).toBe(expected)
  })
})

describe('monacoHandler subscriptions', () => {
  it('registers a redeploy while the live subscription still exists, then removes only the old one', async () => {
    const live = await create(webhookRow('row-1'))
    const next = await create(webhookRow('row-2'))
    expect(subscriptions.map(({ id }) => id)).toEqual(['sub-1', 'sub-2'])

    await remove(webhookRow('row-1', live?.providerConfigUpdates))
    expect(subscriptions.map(({ id }) => id)).toEqual(['sub-2'])
    expect(next?.providerConfigUpdates).toEqual({
      externalId: 'sub-2',
      webhookSecret: 'whsec_sub-2',
    })
  })

  it('replaces the subscription of an earlier attempt whose secret was never stored', async () => {
    await create(webhookRow('row-1'))
    const retried = await create(webhookRow('row-1'))
    expect(subscriptions.map(({ id }) => id)).toEqual(['sub-2'])
    expect(retried?.providerConfigUpdates).toMatchObject({ externalId: 'sub-2' })
  })

  it('cleans up a subscription whose ID was never stored without touching its neighbor', async () => {
    await create(webhookRow('row-1'))
    await create(webhookRow('row-2'))
    await remove(webhookRow('row-1'))
    expect(subscriptions.map(({ id }) => id)).toEqual(['sub-2'])
  })

  it('finishes strict cleanup when the subscription is already gone', async () => {
    await expect(remove(webhookRow('row-1', { externalId: 'gone' }))).resolves.toBeUndefined()
  })

  it('fails strict cleanup when the credential no longer resolves, so it is retried', async () => {
    mockGetToken.mockResolvedValue(null)
    await expect(remove(webhookRow('row-1', { externalId: 'sub-1' }))).rejects.toThrow(/API key/)
  })

  it.each([
    [
      {
        triggerId: 'monaco_deal_stage_changed',
        triggerStage: 'closed-won',
        triggerPipelineId: 'p1',
      },
      [
        {
          trigger_key: 'deal.stage_changed',
          predicate: { to_value: 'closed-won', pipeline_id: 'p1' },
        },
      ],
    ],
    [{ triggerId: 'monaco_deal_stage_changed' }, [{ trigger_key: 'deal.stage_changed' }]],
    [
      { triggerId: 'monaco_account_field_changed', triggerField: 'status' },
      [{ trigger_key: 'account.field_changed', predicate: { field: 'status' } }],
    ],
    [
      { triggerId: 'monaco_deal_won', triggerStage: 'left-over', triggerField: 'left-over' },
      [{ trigger_key: 'deal.won' }],
    ],
  ])('sends only the filters the event takes for %o', async (config, triggers) => {
    await create(webhookRow('row-1', config))
    expect(subscriptions[0]?.request.triggers).toEqual(triggers)
  })

  it('refuses a field trigger without a field before calling Monaco', async () => {
    await expect(
      create(webhookRow('row-1', { triggerId: 'monaco_deal_field_changed' }))
    ).rejects.toBeInstanceOf(WebhookDeploymentConfigurationError)
    expect(subscriptions).toEqual([])
  })

  it.each([
    [422, true],
    [429, false],
    [503, false],
  ])('treats HTTP %i as a configuration error: %s', async (status, isConfigurationError) => {
    mockOutboundFetch.mockResolvedValue(json(status, { error: { code: 'x', message: 'Nope' } }))
    const error = await create(webhookRow('row-1'))?.catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(Error)
    expect(error instanceof WebhookDeploymentConfigurationError).toBe(isConfigurationError)
  })
})
