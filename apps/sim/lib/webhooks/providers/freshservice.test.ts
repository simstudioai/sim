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
  it('accepts a call that carries the secret', async () => {
    expect(await statusFor({ 'x-sim-webhook-secret': 'secret' }, 'secret')).toBeNull()
  })

  it.each([
    ['no secret', {}],
    ['the wrong secret', { 'x-sim-webhook-secret': 'guess' }],
  ])('refuses a call with %s', async (_case, headers) => {
    expect(await statusFor(headers, 'secret')).toBe(401)
  })
})
