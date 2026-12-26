import { environmentUtilsMockFns, resetEnvironmentUtilsMock } from '@sim/testing'
import {
  billingAttributionMock,
  billingAttributionMockFns,
} from '@sim/testing/mocks/billing-attribution.mock'
import type { NextRequest } from 'next/server'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { OutboundRoutingError } from '@/lib/core/network/routing'
import { isUnavailableFailure } from '@/lib/core/orchestration/types'

const { mockGetEffectiveDecryptedEnv, mockGetExecutionEnvironment } = environmentUtilsMockFns

afterAll(resetEnvironmentUtilsMock)

const { mockGetProviderHandler } = vi.hoisted(() => ({
  mockGetProviderHandler: vi.fn(),
}))

vi.mock('@/lib/webhooks/providers', () => ({
  getProviderHandler: mockGetProviderHandler,
}))

vi.mock('@/lib/billing/core/attribution', () => billingAttributionMock)

import {
  cleanupExternalWebhook,
  createExternalWebhookSubscription,
  getReplacedSubscriptionSecrets,
  hasWebhookConfigChanged,
} from '@/lib/webhooks/provider-subscriptions'

const mockGetWorkspaceBilledAccountUserId =
  billingAttributionMockFns.mockGetWorkspaceBilledAccountUserId

describe('createExternalWebhookSubscription', () => {
  beforeEach(() => {
    mockGetEffectiveDecryptedEnv.mockResolvedValue({ ASHBY_API_KEY: 'real-secret-key' })
  })

  it.each([
    ['{{ASHBY_API_KEY}}', '{{ASHBY_API_KEY}}'],
    ['real-secret-key', '[REDACTED_SECRET]'],
  ])(
    'projects configured credential %s out of provider failures while preserving status',
    async (apiKey, replacement) => {
      const failure = Object.assign(new Error('Provider refused real-secret-key'), { status: 429 })
      mockGetProviderHandler.mockReturnValue({
        createSubscription: async () => {
          throw failure
        },
      })
      await expect(
        createExternalWebhookSubscription(
          {} as NextRequest,
          { provider: 'ashby', providerConfig: { apiKey } },
          { workspaceId: 'ws-1' },
          'user-1',
          'req-1'
        )
      ).rejects.toMatchObject({ message: `Provider refused ${replacement}`, status: 429 })
    }
  )

  it('keeps an egress outage classified as unavailable', async () => {
    mockGetProviderHandler.mockReturnValue({
      createSubscription: async () => {
        throw new Error('Provider call failed', {
          cause: new OutboundRoutingError('GATEWAY_UNAVAILABLE'),
        })
      },
    })
    const failure = await createExternalWebhookSubscription(
      {} as NextRequest,
      { provider: 'ashby', providerConfig: {} },
      { workspaceId: 'ws-1' },
      'user-1',
      'req-1'
    ).catch((error: unknown) => error)

    expect(isUnavailableFailure(failure)).toBe(true)
  })

  it('resolves {{ENV_VAR}} references in providerConfig before calling the provider', async () => {
    const createSubscription = vi.fn().mockResolvedValue({
      providerConfigUpdates: { externalId: 'ext-1' },
    })
    mockGetProviderHandler.mockReturnValue({ createSubscription })

    const webhookData = {
      provider: 'ashby',
      providerConfig: { apiKey: '{{ASHBY_API_KEY}}', triggerId: 'ashby_application_submit' },
    }
    const workflow = { id: 'wf-1', workspaceId: 'ws-1' }

    await createExternalWebhookSubscription(
      {} as NextRequest,
      webhookData,
      workflow,
      'user-1',
      'req-1'
    )

    expect(mockGetEffectiveDecryptedEnv).toHaveBeenCalledWith('user-1', 'ws-1')
    const passedWebhook = createSubscription.mock.calls[0][0].webhook
    expect(passedWebhook.providerConfig.apiKey).toBe('real-secret-key')
  })

  it('persists the unresolved providerConfig, not the resolved one, back to the caller', async () => {
    const createSubscription = vi.fn().mockResolvedValue({
      providerConfigUpdates: { externalId: 'ext-1' },
    })
    mockGetProviderHandler.mockReturnValue({ createSubscription })

    const webhookData = {
      provider: 'ashby',
      providerConfig: { apiKey: '{{ASHBY_API_KEY}}', triggerId: 'ashby_application_submit' },
    }
    const workflow = { id: 'wf-1', workspaceId: 'ws-1' }

    const result = await createExternalWebhookSubscription(
      {} as NextRequest,
      webhookData,
      workflow,
      'user-1',
      'req-1'
    )

    expect(result.updatedProviderConfig.apiKey).toBe('{{ASHBY_API_KEY}}')
    expect(result.updatedProviderConfig.externalId).toBe('ext-1')
  })
})

describe('a redeploy whose settings read the same', () => {
  const create = async (apiKey: string) => {
    mockGetEffectiveDecryptedEnv.mockResolvedValue({ API_KEY: apiKey })
    const { updatedProviderConfig } = await createExternalWebhookSubscription(
      {} as NextRequest,
      { provider: 'linear', providerConfig: { apiKey: '{{API_KEY}}' } },
      { workspaceId: 'ws-1' },
      'user-1',
      'req-1'
    )
    return updatedProviderConfig
  }

  it('keeps the replaced secret only while {{API_KEY}} still names the same account', async () => {
    mockGetProviderHandler.mockReturnValue({
      createSubscription: async () => ({ providerConfigUpdates: { webhookSecret: 'issued' } }),
      subscriptionHandover: { scopeFields: ['apiKey'], getEventId: () => null },
    })
    const replaced = await create('key-of-account-a')
    const sameAccount = await create('key-of-account-a')
    const otherAccount = await create('key-of-account-b')

    expect(getReplacedSubscriptionSecrets('linear', replaced, sameAccount)).toEqual({
      webhookSecret: 'issued',
    })
    expect(getReplacedSubscriptionSecrets('linear', replaced, otherAccount)).toBeNull()
    expect(JSON.stringify(replaced)).not.toContain('key-of-account-a')
    expect(hasWebhookConfigChanged(replaced, otherAccount)).toBe(false)
  })
})

describe('cleanupExternalWebhook', () => {
  beforeEach(() => {
    mockGetEffectiveDecryptedEnv.mockResolvedValue({ CALENDLY_API_KEY: 'real-secret-key' })
    mockGetWorkspaceBilledAccountUserId.mockResolvedValue('billing-1')
    mockGetExecutionEnvironment.mockResolvedValue({
      personalDecrypted: {},
      workspaceDecrypted: { CALENDLY_API_KEY: 'real-secret-key' },
    })
  })

  /**
   * Cleanup resolves through the same two-identity reader as the delivery that
   * created the subscription — owner for personal variables, the workspace
   * billing account for workspace ones. Reading both slices as the owner let a
   * non-admin owner without a credential grant leave `{{VAR}}` unresolved, and
   * the provider was handed the literal reference as its credential.
   */
  it.each([
    ['{{CALENDLY_API_KEY}}', '{{CALENDLY_API_KEY}}'],
    ['real-secret-key', '[REDACTED_SECRET]'],
  ])(
    'keeps configured cleanup credential %s out of retryable deployment failures',
    async (apiKey, replacement) => {
      mockGetProviderHandler.mockReturnValue({
        deleteSubscription: async () => {
          throw new Error('Provider refused real-secret-key')
        },
      })
      await expect(
        cleanupExternalWebhook(
          { provider: 'calendly', providerConfig: { apiKey } },
          { userId: 'user-1', workspaceId: 'workspace-1' },
          'req-1',
          { throwOnError: true }
        )
      ).rejects.toThrow(`Provider refused ${replacement}`)
    }
  )

  it('cleans the tracked prior subscription when the replacement has no deletion handler', async () => {
    const external = new Set(['previous-registration'])
    mockGetProviderHandler.mockImplementation((provider: string) =>
      provider === 'plane'
        ? {
            deleteSubscription: async () => {
              external.delete('previous-registration')
            },
          }
        : {}
    )
    await cleanupExternalWebhook(
      {
        provider: 'webhook',
        providerConfig: {
          previousSubscription: {
            provider: 'plane',
            providerConfig: { externalId: 'previous-registration' },
          },
        },
      },
      { userId: 'user-1', workspaceId: 'workspace-1' },
      'request-1',
      { throwOnError: true }
    )
    expect(external.size).toBe(0)
  })

  it('resolves {{ENV_VAR}} references before deleting the provider subscription', async () => {
    const deleteSubscription = vi.fn().mockResolvedValue(undefined)
    mockGetProviderHandler.mockReturnValue({ deleteSubscription })

    const webhook = {
      id: 'webhook-1',
      provider: 'calendly',
      providerConfig: {
        apiKey: '{{CALENDLY_API_KEY}}',
        externalId: 'external-1',
      },
    }
    const workflow = {
      id: 'workflow-1',
      userId: 'user-1',
      workspaceId: 'workspace-1',
    }

    await cleanupExternalWebhook(webhook, workflow, 'request-1')

    expect(mockGetExecutionEnvironment).toHaveBeenCalledWith('user-1', 'billing-1', 'workspace-1')
    expect(deleteSubscription).toHaveBeenCalledWith(
      expect.objectContaining({
        webhook: expect.objectContaining({
          providerConfig: {
            apiKey: 'real-secret-key',
            externalId: 'external-1',
          },
        }),
      })
    )
    expect(webhook.providerConfig.apiKey).toBe('{{CALENDLY_API_KEY}}')
  })
})

describe('hasWebhookConfigChanged', () => {
  it('treats a Gmail trigger whose poll saved held progress as unchanged on redeploy', () => {
    const deployed = { labelIds: ['INBOX'], historyId: '100' }
    const polled = {
      ...deployed,
      partialRecord: { historyId: '100', deliveredIds: ['m-a'] },
    }

    expect(hasWebhookConfigChanged(polled, deployed)).toBe(false)
  })

  it('keeps an Outlook trigger that is partway through a backlog on redeploy', () => {
    const deployed = { folderIds: ['inbox'], lastCheckedTimestamp: '2026-12-18T09:00:00.000Z' }
    const polled = {
      ...deployed,
      lastCheckedTimestamp: '2026-12-18T09:05:00.000Z',
      handledEmails: { '0123456789abcdef': 1_797_584_640_000 },
    }

    expect(hasWebhookConfigChanged(polled, deployed)).toBe(false)
  })

  it('keeps an Airtable webhook that has received pings when nothing the user set changed', () => {
    const deployed = { baseId: 'appAAAAAAAAAAAAAA', tableId: 'tblAAAAAAAAAAAAAA' }
    const pinged = { ...deployed, externalWebhookCursor: 42, macSecret: 'c2VjcmV0' }

    expect(hasWebhookConfigChanged(pinged, deployed)).toBe(false)
  })

  it.each([
    ['RevenueCat', { externalId: 'int-1', authHeaderSecret: 'secret-1' }],
    ['Grain', { externalId: 'hook-1', externalIds: ['hook-1', 'hook-2'] }],
  ])('keeps a %s subscription the editor redeploys without its issued fields', (_name, issued) => {
    const fromEditor = { triggerId: 'trigger-1' }
    expect(hasWebhookConfigChanged({ ...fromEditor, ...issued }, fromEditor)).toBe(false)
  })

  it('recreates an Airtable webhook when Include Full Record Data is toggled', () => {
    const deployed = { baseId: 'appAAAAAAAAAAAAAA', includeCellValues: false }
    const pinged = { ...deployed, externalWebhookCursor: 42, macSecret: 'c2VjcmV0' }

    expect(hasWebhookConfigChanged(pinged, { ...deployed, includeCellValues: true })).toBe(true)
  })
})
