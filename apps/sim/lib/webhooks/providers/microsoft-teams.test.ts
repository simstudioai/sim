import { account } from '@sim/db/schema'
import { hmacSha256Base64 } from '@sim/security/hmac'
import {
  authOAuthUtilsMock,
  authOAuthUtilsMockFns,
  inputValidationMock,
  jsonResponse,
  queueTableRows,
} from '@sim/testing'
import { triggersMock } from '@sim/testing/mocks/triggers.mock'
import { NextRequest } from 'next/server'
import { describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/core/security/input-validation.server', () => inputValidationMock)
vi.mock('@/lib/oauth/credential-service', () => authOAuthUtilsMock)
vi.mock('@/triggers', () => triggersMock)

import { buildProviderConfig } from '@/lib/webhooks/deploy'
import { microsoftTeamsHandler } from '@/lib/webhooks/providers/microsoft-teams'
import type { BlockState } from '@/stores/workflows/workflow/types'
import { microsoftTeamsChatSubscriptionTrigger } from '@/triggers/microsoftteams/chat_webhook'

const WEBHOOK_ID = 'webhook-uuid-1234'

function makeRequest(body: string): NextRequest {
  return new NextRequest('https://app.example.com/api/webhooks/trigger/abc', {
    method: 'POST',
    body,
    headers: { 'Content-Type': 'application/json' },
  })
}

function makeNotificationBody(clientState?: unknown): string {
  return JSON.stringify({
    value: [
      {
        subscriptionId: 'sub-1',
        changeType: 'created',
        resource: 'chats/19:abc@thread.v2/messages/1700000000000',
        resourceData: { id: '1700000000000' },
        ...(clientState !== undefined ? { clientState } : {}),
      },
    ],
  })
}

async function runVerifyAuth(rawBody: string, providerConfig: Record<string, unknown>) {
  return microsoftTeamsHandler.verifyAuth!({
    webhook: { id: WEBHOOK_ID },
    workflow: {},
    request: makeRequest(rawBody),
    rawBody,
    requestId: 'test-req',
    providerConfig,
  })
}

describe('microsoftTeamsHandler verifyAuth (chat subscription clientState)', () => {
  const chatSubscriptionConfig = { triggerId: 'microsoftteams_chat_subscription' }

  it('accepts notifications whose clientState matches the webhook id', async () => {
    const res = await runVerifyAuth(makeNotificationBody(WEBHOOK_ID), chatSubscriptionConfig)
    expect(res).toBeNull()
  })

  it('rejects notifications with a forged clientState', async () => {
    const res = await runVerifyAuth(makeNotificationBody('forged'), chatSubscriptionConfig)
    expect(res?.status).toBe(401)
  })

  it('rejects batches where any notification has a mismatched clientState', async () => {
    const rawBody = JSON.stringify({
      value: [
        { subscriptionId: 'sub-1', resourceData: { id: '1' }, clientState: WEBHOOK_ID },
        { subscriptionId: 'sub-2', resourceData: { id: '2' }, clientState: 'forged' },
      ],
    })
    const res = await runVerifyAuth(rawBody, chatSubscriptionConfig)
    expect(res?.status).toBe(401)
  })

  it('fails closed when the webhook record has no id', async () => {
    const res = await microsoftTeamsHandler.verifyAuth!({
      webhook: {},
      workflow: {},
      request: makeRequest(makeNotificationBody('')),
      rawBody: makeNotificationBody(''),
      requestId: 'test-req',
      providerConfig: chatSubscriptionConfig,
    })
    expect(res?.status).toBe(401)
  })
})

describe('microsoftTeamsHandler verifyAuth (outgoing webhook HMAC)', () => {
  const secretBase64 = Buffer.from('super-secret').toString('base64')
  const outgoingWebhookConfig = { triggerId: 'microsoftteams_webhook', hmacSecret: secretBase64 }

  function signedRequest(rawBody: string): NextRequest {
    const signature = hmacSha256Base64(rawBody, Buffer.from(secretBase64, 'base64'))
    return new NextRequest('https://app.example.com/api/webhooks/trigger/abc', {
      method: 'POST',
      body: rawBody,
      headers: { 'Content-Type': 'application/json', Authorization: `HMAC ${signature}` },
    })
  }

  it('accepts a request with a valid HMAC signature', async () => {
    const rawBody = JSON.stringify({ type: 'message', text: 'hi' })
    const res = await microsoftTeamsHandler.verifyAuth!({
      webhook: { id: WEBHOOK_ID },
      workflow: {},
      request: signedRequest(rawBody),
      rawBody,
      requestId: 'test-req',
      providerConfig: outgoingWebhookConfig,
    })
    expect(res).toBeNull()
  })

  it('fails closed when no HMAC secret is configured for an outgoing webhook trigger', async () => {
    const rawBody = JSON.stringify({ type: 'message', text: 'hi' })
    const res = await runVerifyAuth(rawBody, { triggerId: 'microsoftteams_webhook' })
    expect(res?.status).toBe(401)
  })
})

describe('microsoftTeamsHandler extractIdempotencyId', () => {
  it('derives a key from subscriptionId + messageId for Graph change notifications', () => {
    const body = JSON.parse(makeNotificationBody(WEBHOOK_ID)) as unknown
    expect(microsoftTeamsHandler.extractIdempotencyId!(body)).toBe(`sub-1:1700000000000`)
  })

  it('derives a key from the Activity id for outgoing webhook messages', () => {
    const body = { id: 'activity-123', type: 'message', text: 'hi' }
    expect(microsoftTeamsHandler.extractIdempotencyId!(body)).toBe('activity-123')
  })
})

describe('microsoftTeamsHandler formatInput (outgoing webhook channelData)', () => {
  describe('handleChallenge', () => {
    function challengeRequest(method: string): NextRequest {
      return new NextRequest(
        'https://app.example.com/api/webhooks/trigger/abc?validationToken=token-123',
        { method }
      )
    }

    it('echoes the validation token for the POST Microsoft Graph sends', async () => {
      const response = microsoftTeamsHandler.handleChallenge!(
        {},
        challengeRequest('POST'),
        'teams-challenge-post',
        'abc'
      )

      expect(response?.status).toBe(200)
      await expect(response?.text()).resolves.toBe('token-123')
    })
  })
})

/** Creates a chat subscription, with Microsoft Graph answering through `respond`. */
async function createChatSubscription(
  providerConfig: Record<string, unknown>,
  respond: () => Response
) {
  authOAuthUtilsMockFns.mockResolveOAuthAccountId.mockResolvedValueOnce({
    accountId: 'account-1',
    usedCredentialTable: true,
  })
  queueTableRows(account, [{ userId: 'user-1' }])
  authOAuthUtilsMockFns.mockRefreshAccessTokenIfNeeded.mockResolvedValueOnce('graph-token')
  const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => respond())
  vi.stubGlobal('fetch', fetchMock)
  const result = await microsoftTeamsHandler.createSubscription?.({
    webhook: {
      id: WEBHOOK_ID,
      path: 'abc',
      providerConfig: { ...providerConfig, credentialId: 'credential-1' },
    },
    workflow: {},
    userId: 'user-1',
    requestId: 'test-req',
    request: makeRequest('{}'),
  })
  return { result, bodies: fetchMock.mock.calls.map(([, init]) => JSON.parse(String(init?.body))) }
}

describe('microsoftTeamsHandler createSubscription', () => {
  it('subscribes to the chat entered in the trigger', async () => {
    const chatField = microsoftTeamsChatSubscriptionTrigger.subBlocks.find(
      (subBlock) => subBlock.title === 'Chat ID'
    )
    const block = {
      id: 'block-1',
      type: 'microsoft_teams',
      subBlocks: {
        triggerCredentials: { value: 'credential-1' },
        [String(chatField?.id)]: { value: '19:abc@thread.v2' },
      },
    } as unknown as BlockState
    const { providerConfig, missingFields } = buildProviderConfig(
      block,
      microsoftTeamsChatSubscriptionTrigger.id,
      microsoftTeamsChatSubscriptionTrigger
    )
    expect(missingFields).toEqual([])

    const { result, bodies } = await createChatSubscription(providerConfig, () =>
      jsonResponse({ id: 'sub-1', expirationDateTime: '2030-01-01T00:00:00Z' })
    )

    expect(bodies).toHaveLength(1)
    expect(bodies[0]).toMatchObject({
      resource: '/chats/19:abc@thread.v2/messages',
      clientState: WEBHOOK_ID,
    })
    expect(result?.providerConfigUpdates).toMatchObject({ externalSubscriptionId: 'sub-1' })
  })

  it.each([
    [403, 'Teams error: Subscription limit reached.'],
    [401, /reconnect your Microsoft Teams account/],
  ])('explains a %i from Microsoft Graph', async (status, message) => {
    await expect(
      createChatSubscription(
        { triggerId: 'microsoftteams_chat_subscription', triggerChatId: '19:abc@thread.v2' },
        () => jsonResponse({ error: { message: 'Subscription limit reached.' } }, status)
      )
    ).rejects.toThrow(message)
  })
})
