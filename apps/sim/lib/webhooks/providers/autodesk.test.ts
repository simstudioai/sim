import { createHmac } from 'node:crypto'
import { authOAuthUtilsMock } from '@sim/testing/mocks/auth-oauth-utils.mock'
import { NextRequest } from 'next/server'
import { describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/oauth/credential-service', () => authOAuthUtilsMock)

import { autodeskHandler } from '@/lib/webhooks/providers/autodesk'

const SECRET = 'autodesk-hook-secret'
const rawBody = JSON.stringify({
  version: '1.0',
  resourceUrn: 'urn:adsk.wipprod:fs.file:vf.abc?version=1',
  hook: { hookId: 'hook-1', event: 'dm.version.added', system: 'data' },
  payload: { name: 'model.rvt', version: '1' },
})

function sign(body: string, secret: string): string {
  return `sha1hash=${createHmac('sha1', secret).update(body, 'utf8').digest('hex')}`
}

function verify(body: string, signature: string | null, providerConfig: Record<string, unknown>) {
  return autodeskHandler.verifyAuth?.({
    webhook: { id: 'wh_1' },
    workflow: {},
    request: new NextRequest('http://localhost/api/webhooks/trigger/p1', {
      method: 'POST',
      headers: signature ? { 'x-adsk-signature': signature } : {},
    }),
    rawBody: body,
    requestId: 'autodesk-auth',
    providerConfig,
  })
}

describe('Autodesk webhook verifyAuth', () => {
  const config = { webhookSecret: SECRET }

  it('accepts a delivery signed with the hook secret', async () => {
    expect(await verify(rawBody, sign(rawBody, SECRET), config)).toBeNull()
  })

  it('rejects a delivery whose body was changed after signing', async () => {
    const tampered = rawBody.replace('model.rvt', 'other.rvt')
    expect((await verify(tampered, sign(rawBody, SECRET), config))?.status).toBe(401)
  })

  it('rejects a delivery signed with another secret', async () => {
    expect((await verify(rawBody, sign(rawBody, 'wrong-secret'), config))?.status).toBe(401)
  })

  it('rejects a delivery without a signature header', async () => {
    expect((await verify(rawBody, null, config))?.status).toBe(401)
  })

  it('rejects a bare hex digest without the sha1hash= prefix', async () => {
    const bare = sign(rawBody, SECRET).slice('sha1hash='.length)
    expect((await verify(rawBody, bare, config))?.status).toBe(401)
  })

  it('rejects every delivery when no secret is stored', async () => {
    expect((await verify(rawBody, sign(rawBody, SECRET), {}))?.status).toBe(401)
  })
})
