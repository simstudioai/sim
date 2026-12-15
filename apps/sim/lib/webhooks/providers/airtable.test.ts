import { hmacSha256Hex } from '@sim/security/hmac'
import { authOAuthUtilsMock } from '@sim/testing/mocks/auth-oauth-utils.mock'
import { dbChainMockFns, resetDbChainMock } from '@sim/testing/mocks/database.mock'
import { createMockRequest } from '@sim/testing/mocks/request.mock'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { mockFetch, mockGetCredentialAccessToken } = vi.hoisted(() => ({
  mockFetch: vi.fn(),
  mockGetCredentialAccessToken: vi.fn(),
}))
vi.mock('@/lib/core/network/outbound-fetch.server', () => ({ outboundFetch: mockFetch }))
vi.mock('@/lib/oauth/credential-service', () => authOAuthUtilsMock)
vi.mock('@/lib/webhooks/provider-subscription-utils', () => ({
  getCredentialAccessToken: mockGetCredentialAccessToken,
  getNotificationUrl: (webhook: { path: string }) =>
    `https://sim.test/api/webhooks/trigger/${webhook.path}`,
  getProviderConfig: (webhook: { providerConfig: Record<string, unknown> }) =>
    webhook.providerConfig,
}))

import { isRetryableInfrastructureError } from '@/lib/core/errors/retryable-infrastructure'
import { airtableHandler } from '@/lib/webhooks/providers/airtable'

const { renewal, formatInput, createSubscription } = airtableHandler
if (!renewal || !formatInput || !createSubscription) {
  throw new Error('Airtable handler is missing renewal, formatInput, or createSubscription')
}

const BASE_ID = 'appAAAAAAAAAAAAAA'
const TABLE_ID = 'tblAAAAAAAAAAAAAA'
const OLD_HOOK = 'achOLDOLDOLDOLDOL'
const NEW_HOOK = 'achNEWNEWNEWNEWNE'
const HOOK_URL = `https://api.airtable.com/v0/bases/${BASE_ID}/webhooks`

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status })
}

function callKey(url: unknown, init?: RequestInit) {
  return `${init?.method ?? 'GET'} ${String(url).replace(HOOK_URL, '')}`
}

/** Routes each Airtable call to a response by method and path. */
function airtableApi(routes: Record<string, () => Response>) {
  mockFetch.mockImplementation(async (url: string, init?: RequestInit) => {
    const route = routes[callKey(url, init)]
    if (!route) throw new Error(`Unexpected Airtable call: ${callKey(url, init)}`)
    return route()
  })
}

function calls(key: string): RequestInit[] {
  return mockFetch.mock.calls
    .filter(([url, init]) => callKey(url, init) === key)
    .map(([, init]) => init)
}

const created = () =>
  json({ id: NEW_HOOK, macSecretBase64: 'bmV3', expirationTime: '2026-12-22T00:00:00.000Z' })

beforeEach(() => {
  resetDbChainMock()
  mockFetch.mockReset()
  mockGetCredentialAccessToken.mockResolvedValue('airtable-token')
})

describe('airtable ping MAC', () => {
  const secretBase64 = Buffer.from('airtable-mac-secret').toString('base64')
  const rawBody = JSON.stringify({
    base: { id: BASE_ID },
    webhook: { id: OLD_HOOK },
    timestamp: '2026-12-15T10:00:00.000Z',
  })
  const validMac = `hmac-sha256=${hmacSha256Hex(rawBody, Buffer.from(secretBase64, 'base64'))}`

  function verify(headers: Record<string, string>, providerConfig: Record<string, unknown>) {
    return airtableHandler.verifyAuth?.({
      webhook: {},
      workflow: {},
      request: createMockRequest('POST', undefined, headers),
      rawBody,
      requestId: 'request-1',
      providerConfig,
    })
  }

  it('accepts a ping signed with the base64-decoded MAC secret', async () => {
    expect(
      await verify({ 'x-airtable-content-mac': validMac }, { macSecret: secretBase64 })
    ).toBeNull()
  })

  it('rejects a ping signed with the base64 text instead of the decoded key', async () => {
    const wrongKey = `hmac-sha256=${hmacSha256Hex(rawBody, secretBase64)}`
    const res = await verify({ 'x-airtable-content-mac': wrongKey }, { macSecret: secretBase64 })
    expect(res?.status).toBe(401)
  })

  it('rejects an unsigned ping once the webhook has a secret', async () => {
    const res = await verify({}, { macSecret: secretBase64 })
    expect(res?.status).toBe(401)
  })

  it('accepts pings for webhooks created before secrets were stored', async () => {
    expect(await verify({}, { externalId: OLD_HOOK })).toBeNull()
  })
})

describe('airtable webhook creation', () => {
  const create = (includeCellValues: boolean) =>
    createSubscription({
      webhook: {
        id: 'hook-1',
        path: 'airtable-path',
        providerConfig: {
          baseId: BASE_ID,
          tableId: TABLE_ID,
          credentialId: 'cred-1',
          includeCellValues,
        },
      },
      workflow: {},
      userId: 'user-1',
      requestId: 'request-1',
      request: createMockRequest('POST'),
    })
  const sentIncludes = () =>
    JSON.parse(String(calls('POST ')[0].body)).specification.options.includes

  it('asks for full record data when the trigger switch is on', async () => {
    airtableApi({ 'POST ': created })

    const result = await create(true)

    expect(sentIncludes()).toEqual({
      includePreviousCellValues: true,
      includeCellValuesInFieldIds: 'all',
    })
    expect(result?.providerConfigUpdates).toMatchObject({ externalId: NEW_HOOK, macSecret: 'bmV3' })
  })

  it('asks for previous cell values even with the switch off', async () => {
    airtableApi({ 'POST ': created })

    await create(false)

    expect(sentIncludes()).toEqual({ includePreviousCellValues: true })
  })
})

describe('airtable webhook renewal', () => {
  const HOUR = 60 * 60 * 1000
  const renew = () =>
    renewal.renew({
      webhook: {
        id: 'hook-1',
        path: 'airtable-path',
        providerConfig: {
          baseId: BASE_ID,
          tableId: TABLE_ID,
          externalId: OLD_HOOK,
          credentialId: 'cred-1',
          includeCellValues: true,
          externalWebhookCursor: 41,
        },
      },
      requestId: 'renewal-hook-1',
    })
  const listed = (hook: Record<string, unknown>) => () =>
    json({
      webhooks: [
        {
          id: OLD_HOOK,
          isHookEnabled: true,
          areNotificationsEnabled: true,
          expirationTime: new Date(Date.now() + 6 * 24 * HOUR).toISOString(),
          ...hook,
        },
      ],
    })
  const expiringSoon = { expirationTime: new Date(Date.now() + 24 * HOUR).toISOString() }
  const refreshed = () => json({ expirationTime: '2026-12-22T00:00:00.000Z' })

  it('refreshes a webhook expiring within 72 hours and leaves later ones alone', async () => {
    airtableApi({ 'GET ': listed(expiringSoon), [`POST /${OLD_HOOK}/refresh`]: refreshed })
    expect(await renew()).toBe(true)
    expect(calls(`POST /${OLD_HOOK}/refresh`)).toHaveLength(1)

    mockFetch.mockClear()
    airtableApi({ 'GET ': listed({}) })
    expect(await renew()).toBe(true)
    expect(calls(`POST /${OLD_HOOK}/refresh`)).toHaveLength(0)
  })

  it('re-enables notifications Airtable turned off, even when no refresh is due', async () => {
    airtableApi({
      'GET ': listed({ areNotificationsEnabled: false }),
      [`POST /${OLD_HOOK}/enableNotifications`]: () => json({}),
    })

    expect(await renew()).toBe(true)
    const [enable] = calls(`POST /${OLD_HOOK}/enableNotifications`)
    expect(JSON.parse(String(enable.body))).toEqual({ enable: true })
  })

  it('re-enables notifications alongside a successful refresh', async () => {
    airtableApi({
      'GET ': listed({ ...expiringSoon, areNotificationsEnabled: false }),
      [`POST /${OLD_HOOK}/enableNotifications`]: () => json({}),
      [`POST /${OLD_HOOK}/refresh`]: refreshed,
    })

    expect(await renew()).toBe(true)
    expect(calls(`POST /${OLD_HOOK}/enableNotifications`)).toHaveLength(1)
    expect(calls(`POST /${OLD_HOOK}/refresh`)).toHaveLength(1)
  })

  it('counts a refused re-enable as a failure', async () => {
    airtableApi({
      'GET ': listed({ areNotificationsEnabled: false }),
      [`POST /${OLD_HOOK}/enableNotifications`]: () => json({}, 403),
    })

    expect(await renew()).toBe(false)
  })

  it('recreates a webhook the list no longer has, with the same specification', async () => {
    airtableApi({
      'GET ': () => json({ webhooks: [] }),
      [`DELETE /${OLD_HOOK}`]: () => json({}, 404),
      'POST ': created,
    })
    dbChainMockFns.returning.mockResolvedValueOnce([{ id: 'hook-1' }])

    expect(await renew()).toBe(true)
    expect(JSON.parse(String(calls('POST ')[0].body))).toEqual({
      notificationUrl: 'https://sim.test/api/webhooks/trigger/airtable-path',
      specification: {
        options: {
          filters: { dataTypes: ['tableData'], recordChangeScope: TABLE_ID },
          includes: { includePreviousCellValues: true, includeCellValuesInFieldIds: 'all' },
        },
      },
    })
    expect(calls(`DELETE /${NEW_HOOK}`)).toHaveLength(0)
  })

  it('recreates a webhook the list shows disabled', async () => {
    airtableApi({
      'GET ': listed({ isHookEnabled: false }),
      [`DELETE /${OLD_HOOK}`]: () => json({}),
      'POST ': created,
    })
    dbChainMockFns.returning.mockResolvedValueOnce([{ id: 'hook-1' }])

    expect(await renew()).toBe(true)
    expect(calls('POST ')).toHaveLength(1)
  })

  it('keeps a lapsed webhook Airtable refused to delete instead of adding a second one', async () => {
    airtableApi({
      'GET ': listed({ isHookEnabled: false }),
      [`DELETE /${OLD_HOOK}`]: () => json({}, 500),
      'POST ': created,
    })

    expect(await renew()).toBe(false)
    expect(calls('POST ')).toHaveLength(0)
  })

  it('recreates a webhook whose refresh finds it gone', async () => {
    airtableApi({
      'GET ': listed(expiringSoon),
      [`POST /${OLD_HOOK}/refresh`]: () => json({ error: { type: 'NOT_FOUND' } }, 404),
      [`DELETE /${OLD_HOOK}`]: () => json({}, 404),
      'POST ': created,
    })
    dbChainMockFns.returning.mockResolvedValueOnce([{ id: 'hook-1' }])

    expect(await renew()).toBe(true)
    expect(calls('POST ')).toHaveLength(1)
  })

  it('keeps a live webhook whose refresh was refused', async () => {
    airtableApi({
      'GET ': listed(expiringSoon),
      [`POST /${OLD_HOOK}/refresh`]: () => json({ error: { type: 'INVALID_PERMISSIONS' } }, 403),
    })

    expect(await renew()).toBe(false)
    expect(calls(`DELETE /${OLD_HOOK}`)).toHaveLength(0)
    expect(calls('POST ')).toHaveLength(0)
  })

  it('removes the replacement when saving it fails', async () => {
    airtableApi({
      'GET ': () => json({ webhooks: [] }),
      [`DELETE /${OLD_HOOK}`]: () => json({}),
      'POST ': created,
      [`DELETE /${NEW_HOOK}`]: () => json({}),
    })
    dbChainMockFns.returning.mockRejectedValueOnce(new Error('connection reset'))

    await expect(renew()).rejects.toThrow('connection reset')
    expect(calls(`DELETE /${NEW_HOOK}`)).toHaveLength(1)
  })

  it('removes the replacement when the webhook changed while it was being recreated', async () => {
    airtableApi({
      'GET ': () => json({ webhooks: [] }),
      [`DELETE /${OLD_HOOK}`]: () => json({}),
      'POST ': created,
      [`DELETE /${NEW_HOOK}`]: () => json({}),
    })
    dbChainMockFns.returning.mockResolvedValueOnce([])

    expect(await renew()).toBe(false)
    expect(calls(`DELETE /${NEW_HOOK}`)).toHaveLength(1)
  })
})

describe('airtable ping processing', () => {
  const PAYLOADS = `GET /${OLD_HOOK}/payloads?cursor=41`
  const runPing = () =>
    formatInput({
      webhook: {
        id: 'hook-1',
        providerConfig: {
          baseId: BASE_ID,
          externalId: OLD_HOOK,
          credentialId: 'cred-1',
          externalWebhookCursor: 41,
        },
      },
      workflow: { id: 'workflow-1', userId: 'user-1' },
      body: {},
      headers: {},
      query: {},
      method: 'POST',
      requestId: 'request-1',
    })
  const page = (payloads: unknown[]) => () => json({ cursor: 42, mightHaveMore: false, payloads })
  const errorPayload = { timestamp: 't0', error: true, code: 'INVALID_FILTERS' }
  const change = {
    timestamp: 't1',
    changedTablesById: {
      [TABLE_ID]: {
        changedRecordsById: { recAAAAAAAAAAAAAA: { current: { cellValuesByFieldId: { f: 1 } } } },
      },
    },
  }

  it('fails the run when the cursor cannot be saved, instead of skipping it as claimed', async () => {
    airtableApi({ [PAYLOADS]: page([change]) })
    dbChainMockFns.returning.mockRejectedValueOnce(new Error('connection reset'))

    await expect(runPing()).rejects.toThrow('connection reset')
  })

  it.each([
    ['rate limited', () => json({ errors: [] }, 429)],
    ['unavailable', () => json({}, 503)],
    [
      'unreachable',
      () => {
        throw Object.assign(new Error('fetch failed'), { code: 'ECONNRESET' })
      },
    ],
  ])('hands a ping whose payloads are %s back to the job as retryable', async (_, respond) => {
    airtableApi({ [PAYLOADS]: respond })

    const failure = await runPing().catch((error: unknown) => error)

    expect(isRetryableInfrastructureError(failure)).toBe(true)
    expect(dbChainMockFns.update).not.toHaveBeenCalled()
  })

  it('skips a ping whose only payloads are Airtable error payloads', async () => {
    airtableApi({ [PAYLOADS]: page([errorPayload]) })
    dbChainMockFns.returning.mockResolvedValueOnce([{ id: 'hook-1' }])

    expect((await runPing()).input).toBeNull()
  })

  it('keeps an error payload alongside real changes', async () => {
    airtableApi({ [PAYLOADS]: page([errorPayload, change]) })
    dbChainMockFns.returning.mockResolvedValueOnce([{ id: 'hook-1' }])

    expect((await runPing()).input).toMatchObject({
      payloads: [errorPayload, change],
      airtableChanges: [{ recordId: 'recAAAAAAAAAAAAAA', changedFields: { f: 1 } }],
    })
  })
})
