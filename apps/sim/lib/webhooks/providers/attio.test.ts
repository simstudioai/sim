import { hmacSha256Hex } from '@sim/security/hmac'
import { authOAuthUtilsMock, authOAuthUtilsMockFns } from '@sim/testing/mocks/auth-oauth-utils.mock'
import { queueTableRows } from '@sim/testing/mocks/database.mock'
import { schemaMock } from '@sim/testing/mocks/schema.mock'
import { NextRequest } from 'next/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/oauth/credential-service', () => authOAuthUtilsMock)

import { attioHandler } from '@/lib/webhooks/providers/attio'

const SECRET = 'attio-signing-secret'
const rawBody = JSON.stringify({ events: [{ event_type: 'record.created' }] })

function verify(signature: string, providerConfig: Record<string, unknown>) {
  return attioHandler.verifyAuth?.({
    webhook: { id: 'wh_1' },
    workflow: {},
    request: new NextRequest('http://localhost/test', {
      headers: { 'Attio-Signature': signature },
    }),
    rawBody,
    requestId: 'attio-auth',
    providerConfig,
  })
}

describe('Attio webhook verifyAuth', () => {
  it.each([{}, { webhookSecret: '' }])(
    'rejects a delivery when no signing secret is stored: %j',
    async (providerConfig) => {
      expect((await verify('forged', providerConfig))?.status).toBe(401)
    }
  )

  it('accepts only a delivery signed with the stored secret', async () => {
    const config = { webhookSecret: SECRET }
    expect(await verify(hmacSha256Hex(rawBody, SECRET), config)).toBeNull()
    expect((await verify(hmacSha256Hex(rawBody, 'other'), config))?.status).toBe(401)
  })
})

describe('Attio webhook createSubscription', () => {
  const fetchMock = vi.fn()

  beforeEach(() => {
    fetchMock.mockReset()
    vi.stubGlobal('fetch', fetchMock)
    authOAuthUtilsMockFns.mockResolveOAuthAccountId.mockResolvedValue({ accountId: 'acc_1' })
    authOAuthUtilsMockFns.mockRefreshAccessTokenIfNeeded.mockResolvedValue('attio-token')
    queueTableRows(schemaMock.account, [{ userId: 'user_1' }])
    queueTableRows(schemaMock.account, [{ userId: 'user_1' }])
  })

  it('removes the Attio webhook and fails when the response omits the signing secret', async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ data: { id: { webhook_id: 'attio_wh' } } }))
    fetchMock.mockResolvedValueOnce(Response.json({}))

    await expect(
      attioHandler.createSubscription?.({
        webhook: {
          id: 'wh_1',
          path: 'p1',
          providerConfig: { credentialId: 'cred_1', triggerId: 'attio_record_created' },
        },
        workflow: {},
        userId: 'user_1',
        requestId: 'attio-create',
        request: new NextRequest('http://localhost/api/webhooks'),
      })
    ).rejects.toThrow(/signing secret/)

    const [url, init] = fetchMock.mock.calls[1]
    expect(init.method).toBe('DELETE')
    expect(url).toBe('https://api.attio.com/v2/webhooks/attio_wh')
  })
})
