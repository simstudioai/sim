import { createHmac } from 'node:crypto'
import { webhook } from '@sim/db/schema'
import { queueTableRows, resetDbChainMock } from '@sim/testing'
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
        triggerFolderSelector: 'urn:adsk.wipprod:fs.folder:co.abc',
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

const LIVE_CALLBACK_URL = 'https://sim.test/api/webhooks/trigger/p1'
const OWN_CALLBACK_URL = `${LIVE_CALLBACK_URL}?registration=wh_1`

function hookListResponse(callbackUrl: string) {
  return Response.json({ data: [{ hookId: 'hook-live', callbackUrl }], links: {} })
}

function conflictResponse() {
  return Response.json({ code: 'CONFLICT_ERROR' }, { status: 409 })
}

describe('Autodesk webhook createSubscription conflicts', () => {
  beforeEach(() => {
    mockOutboundFetch.mockReset()
    resetDbChainMock()
  })

  it('registers a callback URL that names its own registration', async () => {
    mockOutboundFetch.mockResolvedValueOnce(hubResponse('US'))
    mockOutboundFetch.mockResolvedValueOnce(createdResponse())

    await createHook({ triggerRegion: '' })

    const [, init] = mockOutboundFetch.mock.calls[1]
    expect(JSON.parse(init.body).callbackUrl).toBe(OWN_CALLBACK_URL)
  })

  it('never deletes a hook another registration on the same path still serves', async () => {
    mockOutboundFetch.mockResolvedValueOnce(hubResponse('US'))
    mockOutboundFetch.mockResolvedValueOnce(conflictResponse())
    mockOutboundFetch.mockResolvedValueOnce(hookListResponse(LIVE_CALLBACK_URL))

    await expect(createHook({ triggerRegion: '' })).rejects.toBeInstanceOf(
      WebhookDeploymentConfigurationError
    )
    const methods = mockOutboundFetch.mock.calls.map(([, init]) => init?.method)
    expect(methods).not.toContain('DELETE')
  })

  it("replaces this registration's own leftover hook", async () => {
    mockOutboundFetch.mockResolvedValueOnce(hubResponse('US'))
    mockOutboundFetch.mockResolvedValueOnce(conflictResponse())
    mockOutboundFetch.mockResolvedValueOnce(hookListResponse(OWN_CALLBACK_URL))
    mockOutboundFetch.mockResolvedValueOnce(new Response(null, { status: 204 }))
    mockOutboundFetch.mockResolvedValueOnce(createdResponse())

    const result = await createHook({ triggerRegion: '' })

    const [deleteUrl, deleteInit] = mockOutboundFetch.mock.calls[3]
    expect(deleteInit.method).toBe('DELETE')
    expect(deleteUrl).toBe(`${HOOK_URL}/hook-live`)
    expect(result?.providerConfigUpdates?.externalId).toBe(
      '/systems/data/events/dm.version.added/hooks/hook-1'
    )
  })
})

function recordedRow(hookId: string) {
  queueTableRows(webhook, [
    { providerConfig: { externalId: `/systems/data/events/dm.version.added/hooks/${hookId}` } },
  ])
}

describe('Autodesk webhook createSubscription recorded hook', () => {
  beforeEach(() => {
    mockOutboundFetch.mockReset()
    resetDbChainMock()
  })

  it('creates the replacement under its own URL before the recorded hook is removed', async () => {
    recordedRow('hook-live')
    mockOutboundFetch.mockResolvedValueOnce(hubResponse('US'))
    mockOutboundFetch.mockResolvedValueOnce(conflictResponse())
    mockOutboundFetch.mockResolvedValueOnce(hookListResponse(OWN_CALLBACK_URL))
    mockOutboundFetch.mockResolvedValueOnce(createdResponse())

    const result = await createHook({ triggerRegion: '' })

    const methods = mockOutboundFetch.mock.calls.map(([, init]) => init?.method)
    expect(methods).not.toContain('DELETE')
    const [, replacementInit] = mockOutboundFetch.mock.calls[3]
    expect(JSON.parse(replacementInit.body).callbackUrl).toBe(
      `${OWN_CALLBACK_URL}&replaces=hook-live`
    )
    expect(result?.providerConfigUpdates?.externalId).toBe(
      '/systems/data/events/dm.version.added/hooks/hook-1'
    )
  })

  it('keeps the recorded hook when its replacement cannot be created', async () => {
    recordedRow('hook-live')
    mockOutboundFetch.mockResolvedValueOnce(hubResponse('US'))
    mockOutboundFetch.mockResolvedValueOnce(conflictResponse())
    mockOutboundFetch.mockResolvedValueOnce(hookListResponse(OWN_CALLBACK_URL))
    mockOutboundFetch.mockResolvedValueOnce(Response.json({ code: 'FORBIDDEN' }, { status: 403 }))

    await expect(createHook({ triggerRegion: '' })).rejects.toBeInstanceOf(
      WebhookDeploymentConfigurationError
    )
    const methods = mockOutboundFetch.mock.calls.map(([, init]) => init?.method)
    expect(methods).not.toContain('DELETE')
  })

  it('still replaces a leftover when the row records a different hook', async () => {
    recordedRow('hook-current')
    mockOutboundFetch.mockResolvedValueOnce(hubResponse('US'))
    mockOutboundFetch.mockResolvedValueOnce(conflictResponse())
    mockOutboundFetch.mockResolvedValueOnce(hookListResponse(OWN_CALLBACK_URL))
    mockOutboundFetch.mockResolvedValueOnce(new Response(null, { status: 204 }))
    mockOutboundFetch.mockResolvedValueOnce(createdResponse())

    await createHook({ triggerRegion: '' })

    const [deleteUrl, deleteInit] = mockOutboundFetch.mock.calls[3]
    expect(deleteInit.method).toBe('DELETE')
    expect(deleteUrl).toBe(`${HOOK_URL}/hook-live`)
  })
})

describe('Autodesk webhook createSubscription typed folder', () => {
  beforeEach(() => {
    mockOutboundFetch.mockReset()
  })

  it('ignores the hub and project pickers when the folder URN is typed', async () => {
    mockOutboundFetch.mockResolvedValueOnce(createdResponse())

    const result = await createHook({
      triggerRegion: 'EMEA',
      triggerFolderUrn: 'urn:adsk.wipemea:fs.folder:co.typed',
    })

    expect(mockOutboundFetch).toHaveBeenCalledTimes(1)
    const [createUrl, init] = mockOutboundFetch.mock.calls[0]
    expect(createUrl).toBe(HOOK_URL)
    expect(init.headers.region).toBe('EMEA')
    const body = JSON.parse(init.body)
    expect(body.hubId).toBeUndefined()
    expect(body.projectId).toBeUndefined()
    expect(result?.providerConfigUpdates?.hookRegion).toBe('EMEA')
  })

  it('rejects a typed folder URN with Region left on Use hub region', async () => {
    await expect(
      createHook({ triggerRegion: '', triggerFolderUrn: 'urn:adsk.wipemea:fs.folder:co.typed' })
    ).rejects.toBeInstanceOf(WebhookDeploymentConfigurationError)
    expect(mockOutboundFetch).not.toHaveBeenCalled()
  })
})
