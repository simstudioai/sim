import { hmacSha256Hex } from '@sim/security/hmac'
import { authOAuthUtilsMock, authOAuthUtilsMockFns } from '@sim/testing/mocks/auth-oauth-utils.mock'
import { dbChainMockFns, resetDbChainMock } from '@sim/testing/mocks/database.mock'
import { createMockRequest } from '@sim/testing/mocks/request.mock'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { mockFetch } = vi.hoisted(() => ({ mockFetch: vi.fn() }))
vi.mock('@/lib/core/network/outbound-fetch.server', () => ({ outboundFetch: mockFetch }))
vi.mock('@/lib/oauth/credential-service', () => authOAuthUtilsMock)
vi.mock('@/lib/webhooks/provider-subscription-utils', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/webhooks/provider-subscription-utils')>()),
  getNotificationUrl: (webhook: { path: string }) =>
    `https://sim.test/api/webhooks/trigger/${webhook.path}`,
  getProviderConfig: (webhook: { providerConfig: Record<string, unknown> }) =>
    webhook.providerConfig,
}))

import { bamboohrHandler } from '@/lib/webhooks/providers/bamboohr'
import { WebhookDeploymentConfigurationError } from '@/lib/webhooks/providers/errors'

const SECRET = 'test-private-key'
const TIMESTAMP = '1770000000'
const EVENT = {
  type: 'employee.updated',
  timestamp: '2026-01-31T18:42:00+0000',
  data: { companyId: '12345', employeeId: '67890', changedFields: ['firstName'] },
}
const BODY = JSON.stringify(EVENT)

function verify(headers: Record<string, string>, secret?: string, rawBody = BODY) {
  return bamboohrHandler.verifyAuth?.({
    webhook: {},
    workflow: {},
    request: createMockRequest('POST', undefined, headers),
    rawBody,
    requestId: 'request-1',
    providerConfig: { webhookSecret: secret },
  })
}

describe('BambooHR webhook signature', () => {
  const signature = hmacSha256Hex(`${BODY}${TIMESTAMP}`, SECRET)
  const headers = { 'x-bamboohr-signature': signature, 'x-bamboohr-timestamp': TIMESTAMP }
  const signed = (timestamp: string) => ({
    'x-bamboohr-signature': hmacSha256Hex(`${BODY}${timestamp}`, SECRET),
    'x-bamboohr-timestamp': timestamp,
  })

  beforeEach(() => {
    vi.useFakeTimers({ now: Number(TIMESTAMP) * 1000 })
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('accepts the body followed by the timestamp, signed with the private key', async () => {
    expect(await verify(headers, SECRET)).toBeNull()
  })

  it.each([
    ['Unix seconds', String(Number(TIMESTAMP) - 240)],
    ['Unix milliseconds', String((Number(TIMESTAMP) + 240) * 1000)],
    ['ISO 8601', new Date((Number(TIMESTAMP) - 240) * 1000).toISOString()],
  ])('accepts a timestamp in %s sent within five minutes', async (_format, timestamp) => {
    expect(await verify(signed(timestamp), SECRET)).toBeNull()
  })

  it.each([
    ['sent six minutes ago', String(Number(TIMESTAMP) - 360)],
    ['dated six minutes ahead', new Date((Number(TIMESTAMP) + 360) * 1000).toISOString()],
    ['that cannot be read as a time', 'yesterday'],
  ])('refuses a correctly signed replay %s', async (_case, timestamp) => {
    expect((await verify(signed(timestamp), SECRET))?.status).toBe(401)
  })

  it.each([
    ['a changed body', headers, SECRET, BODY.replace('67890', '1')],
    ['a changed timestamp', { ...headers, 'x-bamboohr-timestamp': '1770000001' }, SECRET, BODY],
    ['no timestamp', { 'x-bamboohr-signature': signature }, SECRET, BODY],
    ['no signature', { 'x-bamboohr-timestamp': TIMESTAMP }, SECRET, BODY],
    ['another key', headers, 'other-key', BODY],
    ['no stored key', headers, undefined, BODY],
  ])('refuses %s', async (_case, sent, secret, body) => {
    expect((await verify(sent, secret, body))?.status).toBe(401)
  })
})

describe('BambooHR event identity', () => {
  const key = (event: unknown) => bamboohrHandler.extractIdempotencyId?.(event)

  it('keys a retry the same, and the two halves of one edit apart', () => {
    const fields = (changedFields: string[]) => ({
      ...EVENT,
      data: { ...EVENT.data, changedFields },
    })
    expect(key(fields(['b', 'a']))).toBe(key(fields(['a', 'b'])))
    expect(key(fields(['a']))).not.toBe(key(fields(['customField1'])))
    expect(key({ type: 'employee.updated' })).toBeNull()
  })

  it('takes the key from the signed body, over any header the sender chose', () => {
    const headers: Record<string, string> = { 'idempotency-key': 'chosen' }
    bamboohrHandler.enrichHeaders?.(
      { webhook: {}, body: EVENT, requestId: 'request-1', providerConfig: {} },
      headers
    )
    expect(headers['x-sim-idempotency-key']).toBe(key(EVENT))
  })
})

describe('BambooHR webhook registration', () => {
  const requests: { method: string; url: string; body?: Record<string, unknown> }[] = []
  let existing: { id: string; url: string }[]
  const webhook = {
    id: 'webhook-1',
    path: 'path-1',
    providerConfig: {
      triggerId: 'bamboohr_employee_updated',
      credentialId: 'credential-1',
      triggerMonitorFields: 'job title, status',
    },
  }
  const URL_1 = 'https://sim.test/api/webhooks/trigger/path-1?registration=webhook-1'
  const create = (config: Record<string, unknown> = {}, registrationStatus = 'candidate') =>
    bamboohrHandler.createSubscription?.({
      webhook: {
        ...webhook,
        registrationStatus,
        providerConfig: { ...webhook.providerConfig, ...config },
      },
      workflow: {},
      userId: 'user-1',
      requestId: 'request-1',
      request: createMockRequest('POST'),
    })

  afterEach(resetDbChainMock)

  beforeEach(() => {
    requests.length = 0
    existing = []
    authOAuthUtilsMockFns.mockRefreshAccessTokenIfNeeded.mockResolvedValue('access-token')
    authOAuthUtilsMockFns.mockResolveOAuthAccountId.mockResolvedValue({ accountId: 'account-1' })
    resetDbChainMock()
    dbChainMockFns.limit.mockResolvedValue([
      { userId: 'user-1', providerAccountId: 'bamboohr:v1:acme:connection' },
    ])
    mockFetch.mockReset()
    mockFetch.mockImplementation(async (url: string, init: { method: string; body?: string }) => {
      requests.push({
        method: init.method,
        url,
        ...(init.body ? { body: JSON.parse(init.body) } : {}),
      })
      if (url.endsWith('/monitor_fields')) {
        return Response.json({
          fields: [
            { id: '17', name: 'Job Title', alias: 'jobTitle' },
            { id: '4', name: 'Department', alias: 'department' },
            { id: '99', name: 'department', alias: 'customDepartment' },
            { id: '30', name: 'Status', alias: null },
            { id: '20', name: 'Manager', alias: null },
            { id: '21', name: 'Manager', alias: null },
          ],
        })
      }
      if (init.method === 'GET') return Response.json({ webhooks: existing })
      if (init.method === 'DELETE') return new Response('ok')
      return Response.json({ id: '9', privateKey: SECRET }, { status: 201 })
    })
  })

  it('registers at the connected company, replacing its own unfinished registration only', async () => {
    existing = [
      { id: '5', url: URL_1 },
      { id: '6', url: 'https://sim.test/api/webhooks/trigger/path-1?registration=other' },
    ]
    expect(await create()).toEqual({
      providerConfigUpdates: {
        externalId: '9',
        webhookSecret: SECRET,
        apiDomain: 'https://acme.bamboohr.com',
      },
    })
    expect(requests.every(({ url }) => url.startsWith('https://acme.bamboohr.com/'))).toBe(true)
    expect(requests.filter(({ method }) => method === 'DELETE')).toEqual([
      { method: 'DELETE', url: 'https://acme.bamboohr.com/api/v1/webhooks/5' },
    ])
    expect(requests.at(-1)?.body).toMatchObject({
      url: URL_1,
      events: ['employee.updated'],
      monitorFields: ['jobTitle', '30'],
    })
  })

  it('refuses a field BambooHR cannot watch instead of registering without it', async () => {
    await expect(create({ triggerMonitorFields: 'jobTitle, salry' })).rejects.toThrow(
      new WebhookDeploymentConfigurationError('BambooHR cannot watch "salry" with this account.')
    )
    expect(requests.some(({ method }) => method === 'POST')).toBe(false)
  })

  it('replaces nothing when a live registration shares the URL', async () => {
    existing = [{ id: '5', url: URL_1 }]
    await create({}, 'active')
    expect(requests.some(({ method }) => method === 'DELETE')).toBe(false)
  })

  it('treats a failed token request as retryable, not as a missing account', async () => {
    authOAuthUtilsMockFns.mockRefreshAccessTokenIfNeeded.mockResolvedValue(null)
    const error = await create()?.catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(Error)
    expect(error).not.toBeInstanceOf(WebhookDeploymentConfigurationError)
  })

  it('watches the field an alias names over one that only displays it, and refuses a tie', async () => {
    await create({ triggerMonitorFields: 'department' })
    expect(requests.at(-1)?.body).toMatchObject({ monitorFields: ['department'] })
    await expect(create({ triggerMonitorFields: 'Manager' })).rejects.toThrow('20, 21')
  })

  const remove = (config: Record<string, unknown>) =>
    bamboohrHandler.deleteSubscription?.({
      webhook: { ...webhook, providerConfig: { ...webhook.providerConfig, ...config } },
      workflow: {},
      requestId: 'request-1',
      strict: true,
    })

  const deletedUrls = () =>
    requests.filter(({ method }) => method === 'DELETE').map(({ url }) => url)
  const ACME = 'https://acme.bamboohr.com'

  it('deletes the webhook it stored, not a newer one on the same URL', async () => {
    existing = [
      { id: '9', url: URL_1 },
      { id: '12', url: URL_1 },
    ]
    await remove({ externalId: '9', apiDomain: ACME })
    expect(deletedUrls()).toEqual([`${ACME}/api/v1/webhooks/9`])
  })

  it("leaves another user's or company's webhook without blocking cleanup for good", async () => {
    existing = [{ id: '12', url: URL_1 }]
    await remove({ externalId: '9', apiDomain: ACME })
    expect(deletedUrls()).toEqual([])
    existing = [{ id: '9', url: 'https://other.test/hook' }]
    await remove({ externalId: '9', apiDomain: 'https://other.bamboohr.com' })
    expect(deletedUrls()).toEqual([])
  })

  it('reports cleanup that failed for a passing reason, so it is retried', async () => {
    mockFetch.mockResolvedValue(new Response(null, { status: 503 }))
    await expect(remove({ externalId: '9', apiDomain: ACME })).rejects.toThrow('503')
  })

  it("never sends another provider's token", async () => {
    dbChainMockFns.limit.mockResolvedValue([{ userId: 'user-1', providerAccountId: 'acme' }])
    await expect(create()).rejects.toThrow('Reconnect the BambooHR credential')
    expect(authOAuthUtilsMockFns.mockRefreshAccessTokenIfNeeded).not.toHaveBeenCalled()
    expect(mockFetch).not.toHaveBeenCalled()
  })

  it('registers with an API key over HTTP Basic at its own company', async () => {
    authOAuthUtilsMockFns.mockResolveOAuthAccountId.mockResolvedValue({
      accountId: '',
      credentialType: 'service_account',
      providerId: 'bamboohr-service-account',
    })
    authOAuthUtilsMockFns.mockResolveServiceAccountToken.mockResolvedValue({
      accessToken: 'api-key',
      domain: 'globex',
    })
    await create()
    const basic = `Basic ${Buffer.from('api-key:x').toString('base64')}`
    expect(mockFetch.mock.calls.length).toBeGreaterThan(0)
    for (const [url, init] of mockFetch.mock.calls) {
      expect(url).toMatch(/^https:\/\/globex\.bamboohr\.com\//)
      expect(init.headers.Authorization).toBe(basic)
    }
    expect(authOAuthUtilsMockFns.mockRefreshAccessTokenIfNeeded).not.toHaveBeenCalled()
  })

  it("never sends another provider's saved key", async () => {
    authOAuthUtilsMockFns.mockResolveOAuthAccountId.mockResolvedValue({
      accountId: '',
      credentialType: 'service_account',
      providerId: 'freshservice-service-account',
    })
    await expect(create()).rejects.toThrow()
    expect(authOAuthUtilsMockFns.mockResolveServiceAccountToken).not.toHaveBeenCalled()
    expect(mockFetch).not.toHaveBeenCalled()
  })
})
