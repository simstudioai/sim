import { NextRequest } from 'next/server'
import { describe, expect, it } from 'vitest'
import { freshserviceHandler } from '@/lib/webhooks/providers/freshservice'

async function statusFor(headers: Record<string, string>, webhookSecret: string) {
  const response = await freshserviceHandler.verifyAuth?.({
    request: new NextRequest('https://sim.test/api/webhooks/trigger/path', {
      method: 'POST',
      headers,
    }),
    rawBody: '{}',
    requestId: 'test',
    providerConfig: { webhookSecret },
    webhook: {},
    workflow: {},
  })
  return response?.status ?? null
}

describe('freshserviceHandler.verifyAuth', () => {
  it.each([
    ['as the API key in the Authorization header', { authorization: 'secret' }],
    ['as a bearer token', { authorization: 'Bearer secret' }],
    ['as a bearer token with stray spaces', { authorization: 'Bearer  secret' }],
    ['in the X-Sim-Webhook-Secret header', { 'x-sim-webhook-secret': 'secret' }],
  ])('accepts a call that carries the secret %s', async (_case, headers) => {
    expect(await statusFor(headers, 'secret')).toBeNull()
  })

  it.each([
    ['no secret', {}],
    ['the wrong secret', { 'x-sim-webhook-secret': 'guess' }],
    ['the wrong API key', { authorization: 'guess' }],
    ['the secret as Basic credentials', { authorization: 'Basic secret' }],
  ])('refuses a call with %s', async (_case, headers) => {
    expect(await statusFor(headers, 'secret')).toBe(401)
  })
})
