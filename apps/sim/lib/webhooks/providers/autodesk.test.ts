import { createHmac } from 'node:crypto'
import { authOAuthUtilsMock } from '@sim/testing/mocks/auth-oauth-utils.mock'
import { NextRequest } from 'next/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { mockOutboundFetch } = vi.hoisted(() => ({ mockOutboundFetch: vi.fn() }))
vi.mock('@/lib/oauth/credential-service', () => authOAuthUtilsMock)
vi.mock('@/lib/core/network/outbound-fetch.server', () => ({ outboundFetch: mockOutboundFetch }))
vi.mock('@/lib/webhooks/provider-subscription-utils', () => ({
  getNotificationUrl: (webhook: { path: string }) =>
    `https://sim.test/api/webhooks/trigger/${webhook.path}`,
  getProviderConfig: (webhook: { providerConfig: Record<string, unknown> }) =>
    webhook.providerConfig,
  getCredentialAccessToken: async () => 'autodesk-token',
}))

import { autodeskHandler } from '@/lib/webhooks/providers/autodesk'
import { WebhookDeploymentConfigurationError } from '@/lib/webhooks/providers/errors'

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

const HOOK_URL =
  'https://developer.api.autodesk.com/webhooks/v1/systems/data/events/dm.version.added/hooks'

function createHook(providerConfig: Record<string, unknown>) {
  return autodeskHandler.createSubscription?.({
    webhook: {
      id: 'wh_1',
      path: 'p1',
      providerConfig: {
        credentialId: 'cred_1',
        triggerId: 'autodesk_docs_version_added',
        triggerHub: 'b.hub-1',
        triggerProject: 'b.project-1',
        triggerFolderUrn: 'urn:adsk.wipprod:fs.folder:co.abc',
        ...providerConfig,
      },
    },
    workflow: {},
    userId: 'user_1',
    requestId: 'autodesk-create',
    request: new NextRequest('http://localhost/api/webhooks'),
  })
}

function hubResponse(region: string) {
  return Response.json({ data: { id: 'b.hub-1', attributes: { name: 'Hub', region } } })
}

function createdResponse() {
  return new Response(null, { status: 201, headers: { Location: `${HOOK_URL}/hook-1` } })
}

describe('Autodesk webhook createSubscription region', () => {
  beforeEach(() => {
    mockOutboundFetch.mockReset()
  })

  it('creates the hook in the hub region when Region is left on Use hub region', async () => {
    mockOutboundFetch.mockResolvedValueOnce(hubResponse('EMEA'))
    mockOutboundFetch.mockResolvedValueOnce(createdResponse())

    const result = await createHook({ triggerRegion: '' })

    const [hubUrl] = mockOutboundFetch.mock.calls[0]
    expect(hubUrl).toBe('https://developer.api.autodesk.com/project/v1/hubs/b.hub-1')
    const [createUrl, init] = mockOutboundFetch.mock.calls[1]
    expect(createUrl).toBe(HOOK_URL)
    expect(init.headers.region).toBe('EMEA')
    expect(result?.providerConfigUpdates?.hookRegion).toBe('EMEA')
  })

  it('rejects a Region that differs from the hub region without creating a hook', async () => {
    mockOutboundFetch.mockResolvedValueOnce(hubResponse('EMEA'))

    await expect(createHook({ triggerRegion: 'US' })).rejects.toBeInstanceOf(
      WebhookDeploymentConfigurationError
    )
    expect(mockOutboundFetch).toHaveBeenCalledTimes(1)
  })

  it('rejects a blank Region when no hub is selected', async () => {
    await expect(createHook({ triggerRegion: '', triggerHub: '' })).rejects.toBeInstanceOf(
      WebhookDeploymentConfigurationError
    )
    expect(mockOutboundFetch).not.toHaveBeenCalled()
  })

  it('deletes the hook in the region it was created in, not the blank Region field', async () => {
    mockOutboundFetch.mockResolvedValueOnce(new Response(null, { status: 204 }))

    await autodeskHandler.deleteSubscription?.({
      webhook: {
        id: 'wh_1',
        providerConfig: {
          credentialId: 'cred_1',
          triggerRegion: '',
          hookRegion: 'AUS',
          externalId: '/systems/data/events/dm.version.added/hooks/hook-1',
        },
      },
      workflow: {},
      requestId: 'autodesk-delete',
      strict: true,
    })

    const [url, init] = mockOutboundFetch.mock.calls[0]
    expect(url).toBe(`${HOOK_URL}/hook-1`)
    expect(init.method).toBe('DELETE')
    expect(init.headers.region).toBe('AUS')
  })
})
