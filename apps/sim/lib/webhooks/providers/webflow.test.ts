import { account } from '@sim/db/schema'
import {
  authOAuthUtilsMock,
  authOAuthUtilsMockFns,
  inputValidationMock,
  jsonResponse,
  queueTableRows,
} from '@sim/testing'
import { triggersMock } from '@sim/testing/mocks/triggers.mock'
import { NextRequest } from 'next/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/core/security/input-validation.server', () => inputValidationMock)
vi.mock('@/lib/oauth/credential-service', () => authOAuthUtilsMock)
vi.mock('@/triggers', () => triggersMock)

import { buildProviderConfig } from '@/lib/webhooks/deploy'
import { webflowHandler } from '@/lib/webhooks/providers/webflow'
import type { BlockState } from '@/stores/workflows/workflow/types'
import type { TriggerConfig } from '@/triggers/types'
import { webflowCollectionItemChangedTrigger } from '@/triggers/webflow/collection_item_changed'
import { webflowCollectionItemCreatedTrigger } from '@/triggers/webflow/collection_item_created'
import { webflowCollectionItemDeletedTrigger } from '@/triggers/webflow/collection_item_deleted'
import { webflowFormSubmissionTrigger } from '@/triggers/webflow/form_submission'

/** What deploying a block with these values, keyed by field title, saves for the trigger. */
function deployedConfig(
  trigger: TriggerConfig,
  valuesByTitle: Record<string, string>,
  triggerConfig?: Record<string, unknown>
) {
  const subBlocks: Record<string, { value: unknown }> = {
    selectedTriggerId: { value: trigger.id },
    triggerConfig: { value: triggerConfig },
  }
  for (const field of trigger.subBlocks) {
    const value = valuesByTitle[field.title ?? '']
    if (value) subBlocks[field.id] = { value }
  }
  const block = { id: 'block-1', type: 'webflow', subBlocks } as unknown as BlockState
  const { providerConfig, missingFields } = buildProviderConfig(block, trigger.id, trigger)
  expect(missingFields).toEqual([])
  return providerConfig
}

const request = new NextRequest('https://sim.test/webhook', { method: 'POST' })

function skipsItemFrom(collectionId: string, providerConfig: Record<string, unknown>) {
  return webflowHandler.shouldSkipEvent?.({
    webhook: { id: 'webhook-1' },
    body: { payload: { collectionId } },
    requestId: 'request-1',
    providerConfig,
  })
}

describe('webflowHandler', () => {
  const calls: Array<{ method?: string; url: string; body?: unknown }> = []

  beforeEach(() => {
    calls.length = 0
    authOAuthUtilsMockFns.mockGetOAuthToken.mockResolvedValue('webflow-token')
    authOAuthUtilsMockFns.mockResolveOAuthAccountId.mockResolvedValue({
      accountId: 'account-1',
      usedCredentialTable: true,
    })
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        calls.push({
          method: init?.method,
          url,
          body: init?.body ? JSON.parse(String(init.body)) : undefined,
        })
        return jsonResponse({ id: 'hook1' })
      })
    )
  })

  it.each([
    [webflowCollectionItemCreatedTrigger, 'collection_item_created'],
    [webflowCollectionItemChangedTrigger, 'collection_item_changed'],
    [webflowCollectionItemDeletedTrigger, 'collection_item_deleted'],
    [webflowFormSubmissionTrigger, 'form_submission'],
  ])('registers the webhook on the site chosen in $id', async (trigger, triggerType) => {
    const providerConfig = deployedConfig(trigger, { Credentials: 'credential-1', Site: 'site1' })

    const result = await webflowHandler.createSubscription?.({
      webhook: { id: 'webhook-1', path: 'abc', providerConfig },
      workflow: {},
      userId: 'user-1',
      requestId: 'request-1',
      request,
    })

    expect(calls).toMatchObject([
      {
        method: 'POST',
        url: 'https://api.webflow.com/v2/sites/site1/webhooks',
        body: { triggerType },
      },
    ])
    expect(result?.providerConfigUpdates).toEqual({ externalId: 'hook1' })
  })

  describe('deleteSubscription', () => {
    const remove = async () => {
      queueTableRows(account, [{ userId: 'user-1' }])
      authOAuthUtilsMockFns.mockRefreshAccessTokenIfNeeded.mockResolvedValue('webflow-token')
      await webflowHandler.deleteSubscription?.({
        webhook: {
          id: 'webhook-1',
          providerConfig: { externalId: 'hook1', credentialId: 'credential-1' },
        },
        workflow: {},
        requestId: 'request-1',
        strict: true,
      })
    }

    it('removes the webhook by its own ID, with no site needed', async () => {
      await remove()
      expect(calls).toMatchObject([
        { method: 'DELETE', url: 'https://api.webflow.com/v2/webhooks/hook1' },
      ])
    })

    it('treats a webhook Webflow no longer has as removed', async () => {
      vi.mocked(fetch).mockResolvedValueOnce(jsonResponse({}, { status: 404 }))
      await expect(remove()).resolves.toBeUndefined()
    })

    it.each([401, 500])('reports a %i, so the removal is retried', async (status) => {
      vi.mocked(fetch).mockResolvedValueOnce(jsonResponse({}, { status }))
      await expect(remove()).rejects.toThrow(`Failed to delete Webflow webhook: ${status}`)
    })
  })

  describe('formatInput', () => {
    const format = async (triggerId: string, body: unknown) =>
      (
        await webflowHandler.formatInput?.({
          webhook: { id: 'webhook-1', providerConfig: { triggerId } },
          workflow: { id: 'workflow-1', userId: 'user-1' },
          body,
          headers: {},
          query: {},
          method: 'POST',
          requestId: 'request-1',
        })
      )?.input

    const item = {
      id: 'item1',
      cmsLocaleId: 'locale1',
      lastPublished: '2026-01-03T00:00:00.000Z',
      lastUpdated: '2026-01-02T00:00:00.000Z',
      createdOn: '2026-01-01T00:00:00.000Z',
      isArchived: true,
      isDraft: true,
      fieldData: { name: 'Post', slug: 'post' },
    }

    it.each(['created', 'changed', 'deleted'])('reads a collection item %s event', async (kind) => {
      const input = await format(`webflow_collection_item_${kind}`, {
        triggerType: `collection_item_${kind}`,
        payload: {
          ...item,
          siteId: 'site1',
          workspaceId: 'workspace1',
          collectionId: 'collection1',
        },
      })
      expect(input).toEqual({ siteId: 'site1', collectionId: 'collection1', payload: item })
    })

    const submission = {
      siteId: 'site1',
      formId: 'form1',
      name: 'Contact',
      id: 'submission1',
      submittedAt: '2026-01-01T00:00:00.000Z',
      data: { Email: 'person@example.com' },
      schema: [{ fieldName: 'Email', fieldType: 'FormTextInput', fieldElementId: 'element1' }],
      formElementId: 'element2',
    }

    it('reads a form submission event', async () => {
      const input = await format('webflow_form_submission', {
        triggerType: 'form_submission',
        payload: { ...submission, localeId: null },
      })
      expect(input).toEqual(submission)
    })

    it('gives a form submission without a schema an empty list', async () => {
      const { schema: _schema, ...payload } = submission
      expect(await format('webflow_form_submission', { payload })).toMatchObject({ schema: [] })
    })

    it('still reads the older item shape, sent at the top level', async () => {
      const input = await format('webflow_collection_item_created', {
        _id: 'item1',
        _cid: 'collection1',
        _draft: true,
        'created-on': '2026-01-01T00:00:00.000Z',
        name: 'Post',
      })
      expect(input).toMatchObject({
        collectionId: 'collection1',
        payload: {
          id: 'item1',
          createdOn: '2026-01-01T00:00:00.000Z',
          isDraft: true,
          fieldData: { name: 'Post' },
        },
      })
    })
  })

  it.each([
    webflowCollectionItemCreatedTrigger,
    webflowCollectionItemChangedTrigger,
    webflowCollectionItemDeletedTrigger,
  ])('skips items of other collections than the one chosen in $id', (trigger) => {
    const providerConfig = deployedConfig(trigger, {
      Credentials: 'credential-1',
      Site: 'site1',
      Collection: 'collection1',
    })
    expect(skipsItemFrom('collection1', providerConfig)).toBe(false)
    expect(skipsItemFrom('collection2', providerConfig)).toBe(true)
  })

  it('keeps the collection filter of an older deployment', () => {
    const providerConfig = { siteId: 'site1', collectionId: 'collection1' }
    expect(skipsItemFrom('collection1', providerConfig)).toBe(false)
    expect(skipsItemFrom('collection2', providerConfig)).toBe(true)
  })

  it('stops filtering once the collection is cleared, whatever the older saved config holds', () => {
    const providerConfig = deployedConfig(
      webflowCollectionItemCreatedTrigger,
      { Credentials: 'credential-1', Site: 'site1' },
      { siteId: 'site1', collectionId: 'collection1' }
    )
    expect(skipsItemFrom('collection2', providerConfig)).toBe(false)
  })
})
