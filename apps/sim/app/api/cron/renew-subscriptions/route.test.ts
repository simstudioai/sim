/**
 * Tests for the Teams subscription renewal cron route.
 */
import {
  authOAuthUtilsMock,
  createMockRequest,
  dbChainMockFns,
  queueTableRows,
  redisConfigMockFns,
  resetDbChainMock,
  schemaMock,
} from '@sim/testing'
import { authInternalMock, authInternalMockFns } from '@sim/testing/mocks/auth-internal.mock'
import { networkConfigMock, networkConfigMockFns } from '@sim/testing/mocks/network-config.mock'
import {
  createMockWorkspaceApplicationContext,
  workspaceContextMock,
  workspaceContextMockFns,
} from '@sim/testing/mocks/workspace-context.mock'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { mockGetCredentialAccessToken } = vi.hoisted(() => ({
  mockGetCredentialAccessToken: vi.fn(),
}))
const { mockLoadWorkspaceApplicationContext } = workspaceContextMockFns

vi.mock('@/lib/auth/internal', () => authInternalMock)
vi.mock('@/lib/oauth/credential-service', () => authOAuthUtilsMock)
vi.mock('@/lib/core/network/config.server', () => networkConfigMock)
vi.mock('@/lib/workspaces/application/context', () => workspaceContextMock)
vi.mock('@/lib/webhooks/provider-subscription-utils', () => ({
  getCredentialAccessToken: mockGetCredentialAccessToken,
  getNotificationUrl: vi.fn(() => 'https://sim.test/api/webhooks/trigger/hook-1'),
}))
vi.mock('@/lib/webhooks/env-resolver', () => ({
  resolveBackgroundWebhookEnv: vi.fn(async () => ({
    AIRTABLE_TABLE: 'tblRESOLVEDTABLE1',
    TEAMS_CHAT: '19:resolved-chat',
  })),
  resolveWebhookRecordProviderConfig: vi.fn(
    async (
      record: { providerConfig: Record<string, unknown> },
      _userId: string,
      _workspaceId: string | undefined,
      { envVars }: { envVars: Record<string, string> }
    ) => ({
      ...record,
      providerConfig: Object.fromEntries(
        Object.entries(record.providerConfig).map(([key, value]) => [
          key,
          typeof value === 'string'
            ? value.replace(/\{\{(\w+)\}\}/g, (_, name) => envVars[name])
            : value,
        ])
      ),
    })
  ),
}))

import { GET } from './route'

const mockVerifyCronAuth = authInternalMockFns.mockVerifyCronAuth

function createRequest() {
  return createMockRequest(
    'GET',
    undefined,
    {},
    'http://localhost:3000/api/cron/renew-subscriptions'
  )
}

describe('Teams subscription renewal route (fire-and-forget)', () => {
  beforeEach(() => {
    resetDbChainMock()
    redisConfigMockFns.mockAcquireLock.mockResolvedValue(true)
    redisConfigMockFns.mockReleaseLock.mockResolvedValue(true)
    mockVerifyCronAuth.mockReturnValue(null)
  })

  it('skips with 202 when the lock is already held', async () => {
    redisConfigMockFns.mockAcquireLock.mockResolvedValueOnce(false)

    const response = await GET(createRequest())

    expect(response.status).toBe(202)
    const data = await response.json()
    expect(data).toMatchObject({ status: 'skip' })
    expect(dbChainMockFns.select).not.toHaveBeenCalled()
  })

  describe('with outbound routing enabled', () => {
    const graphCalls: Array<{ url: string; organizationId: string | null | undefined }> = []
    let routeOrganizationId: string | null | undefined

    beforeEach(() => {
      graphCalls.length = 0
      routeOrganizationId = undefined
      networkConfigMockFns.mockIsOutboundRoutingEnabled.mockReturnValue(true)
      networkConfigMockFns.mockResolveOutboundRoute.mockImplementation(async (organizationId) => {
        routeOrganizationId = organizationId
        return { kind: 'direct' }
      })
      mockLoadWorkspaceApplicationContext.mockResolvedValue(
        createMockWorkspaceApplicationContext({
          workspaceId: 'workspace-1',
          workspaceOrganizationId: 'org-1',
        })
      )
      mockGetCredentialAccessToken.mockResolvedValue('graph-token')
      vi.stubGlobal(
        'fetch',
        vi.fn(async (url: string) => {
          graphCalls.push({ url, organizationId: routeOrganizationId })
          return new Response(JSON.stringify({ expirationDateTime: '2030-01-01T00:00:00Z' }))
        })
      )
    })

    afterEach(() => {
      networkConfigMockFns.mockIsOutboundRoutingEnabled.mockReturnValue(false)
    })

    it("renews each subscription through its workspace organization's outbound route", async () => {
      queueTableRows(schemaMock.webhook, [
        {
          workspaceId: 'workspace-1',
          webhook: {
            id: 'hook-1',
            providerConfig: {
              triggerId: 'microsoftteams_chat_subscription',
              subscriptionExpiration: new Date(Date.now() + 60_000).toISOString(),
              credentialId: 'credential-1',
              externalSubscriptionId: 'subscription-1',
            },
          },
        },
      ])

      const response = await GET(createRequest(), { params: Promise.resolve({}) })
      expect(response.status).toBe(202)

      await vi.waitFor(() => expect(graphCalls).toHaveLength(1))
      expect(graphCalls[0]).toEqual({
        url: 'https://graph.microsoft.com/v1.0/subscriptions/subscription-1',
        organizationId: 'org-1',
      })
    })

    it.each([
      ['triggerChatId', { triggerChatId: '{{TEAMS_CHAT}}' }],
      ['the chatId of an older deployment', { chatId: '{{TEAMS_CHAT}}' }],
    ])('recreates an expired Teams subscription with %s resolved', async (_label, chat) => {
      const bodies: string[] = []
      vi.stubGlobal(
        'fetch',
        vi.fn(async (_url: string, init?: RequestInit) => {
          if (init?.method === 'PATCH') return new Response(JSON.stringify({}), { status: 404 })
          bodies.push(String(init?.body))
          return new Response(
            JSON.stringify({ id: 'subscription-2', expirationDateTime: '2030-01-01T00:00:00Z' })
          )
        })
      )
      queueTableRows(schemaMock.webhook, [
        {
          workspaceId: 'workspace-1',
          userId: 'user-1',
          webhook: {
            id: 'hook-1',
            providerConfig: {
              triggerId: 'microsoftteams_chat_subscription',
              subscriptionExpiration: new Date(Date.now() + 60_000).toISOString(),
              credentialId: 'credential-1',
              externalSubscriptionId: 'subscription-1',
              ...chat,
            },
          },
        },
      ])

      await GET(createRequest(), { params: Promise.resolve({}) })

      await vi.waitFor(() => expect(bodies).toHaveLength(1))
      expect(JSON.parse(bodies[0]).resource).toBe('/chats/19:resolved-chat/messages')
    })

    it("checks every Airtable webhook each run through its workspace organization's route", async () => {
      const airtableRow = (id: string, subscriptionExpiration?: string) => ({
        workspaceId: 'workspace-1',
        userId: 'user-1',
        webhook: {
          id,
          provider: 'airtable',
          path: id,
          providerConfig: {
            baseId: 'appAAAAAAAAAAAAAA',
            tableId: 'tblAAAAAAAAAAAAAA',
            externalId: `ach${id.toUpperCase().padEnd(14, 'X')}`,
            credentialId: 'credential-1',
            subscriptionExpiration,
          },
        },
      })
      queueTableRows(schemaMock.webhook, [
        airtableRow('legacy'),
        airtableRow('fresh', new Date(Date.now() + 6 * 24 * 60 * 60 * 1000).toISOString()),
      ])

      const response = await GET(createRequest(), { params: Promise.resolve({}) })
      expect(response.status).toBe(202)

      await vi.waitFor(() => expect(graphCalls).toHaveLength(2))
      expect(graphCalls).toEqual([
        {
          url: 'https://api.airtable.com/v0/bases/appAAAAAAAAAAAAAA/webhooks',
          organizationId: 'org-1',
        },
        {
          url: 'https://api.airtable.com/v0/bases/appAAAAAAAAAAAAAA/webhooks',
          organizationId: 'org-1',
        },
      ])
    })

    it('recreates a lapsed Airtable webhook with its {{VAR}} table ID resolved', async () => {
      const createBodies: unknown[] = []
      vi.stubGlobal(
        'fetch',
        vi.fn(async (url: string, init?: RequestInit) => {
          if (url.endsWith('/webhooks') && !init?.method) {
            return new Response(JSON.stringify({ webhooks: [] }))
          }
          if (init?.method === 'POST') {
            createBodies.push(JSON.parse(String(init.body)))
            return new Response(
              JSON.stringify({ id: 'achNEWNEWNEWNEWNE', macSecretBase64: 'c2s=' })
            )
          }
          return new Response('{}')
        })
      )
      dbChainMockFns.returning.mockResolvedValueOnce([{ id: 'hook-1' }])
      queueTableRows(schemaMock.webhook, [
        {
          workspaceId: 'workspace-1',
          userId: 'user-1',
          webhook: {
            id: 'hook-1',
            provider: 'airtable',
            path: 'hook-1',
            providerConfig: {
              baseId: 'appAAAAAAAAAAAAAA',
              tableId: '{{AIRTABLE_TABLE}}',
              externalId: 'achOLDOLDOLDOLDOL',
              credentialId: 'credential-1',
            },
          },
        },
      ])

      await GET(createRequest(), { params: Promise.resolve({}) })

      await vi.waitFor(() => expect(createBodies).toHaveLength(1))
      expect(createBodies[0]).toMatchObject({
        specification: { options: { filters: { recordChangeScope: 'tblRESOLVEDTABLE1' } } },
      })
    })
  })
})
