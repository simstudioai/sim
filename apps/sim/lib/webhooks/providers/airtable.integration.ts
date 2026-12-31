/**
 * Airtable webhooks against real PostgreSQL: overlapping pings that read the same stored cursor
 * must hand each payload to exactly one run, without dropping newer ones; the cursor write must
 * leave every other stored field as it was; and a renewal must not save a replacement hook onto
 * a row retired meanwhile.
 */
import { db } from '@sim/db'
import { user, webhook, workflow, workspace } from '@sim/db/schema'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { generateId } from '@sim/utils/id'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const { mockFetch } = vi.hoisted(() => ({ mockFetch: vi.fn() }))
vi.mock('@/lib/core/network/outbound-fetch.server', () => ({ outboundFetch: mockFetch }))
vi.mock('@/lib/oauth/credential-service', () => ({ getOAuthToken: vi.fn() }))
vi.mock('@/lib/webhooks/provider-subscription-utils', () => ({
  getCredentialAccessToken: vi.fn(async () => 'airtable-token'),
  getNotificationUrl: vi.fn(),
  getProviderConfig: vi.fn(),
}))

import { airtableHandler } from '@/lib/webhooks/providers/airtable'

const { formatInput: formatAirtableInput, renewal } = airtableHandler
if (!formatAirtableInput || !renewal)
  throw new Error('Airtable handler has no formatInput or renewal')

const owner = `airtable-cursor-owner-${generateId()}`
const workspaceId = generateId()
const workflowId = generateId()
const webhookId = generateId()
const BASE_ID = 'appAAAAAAAAAAAAAA'
const TABLE_ID = 'tblAAAAAAAAAAAAAA'

const userConfig = {
  baseId: BASE_ID,
  tableId: '{{AIRTABLE_TABLE}}',
  externalId: 'achAAAAAAAAAAAAAA',
  credentialId: 'credential-1',
  macSecret: 'c2VjcmV0',
}

function payloadPage(cursor: number, transactions: number[] = [cursor]) {
  return new Response(
    JSON.stringify({
      cursor,
      mightHaveMore: false,
      payloads: transactions.map((baseTransactionNumber) => ({
        timestamp: '2026-12-15T10:00:00.000Z',
        baseTransactionNumber,
        changedTablesById: {
          [TABLE_ID]: {
            changedRecordsById: {
              recAAAAAAAAAAAAAA: {
                current: { cellValuesByFieldId: { fldA: 'new' } },
                previous: { cellValuesByFieldId: { fldA: 'old' } },
                unchanged: { cellValuesByFieldId: { fldB: 'kept' } },
              },
            },
          },
        },
      })),
    })
  )
}

/** The config a queued run holds: read when it started, with `{{VAR}}` references resolved. */
const resolvedConfig = { ...userConfig, tableId: TABLE_ID }

/** A run as the queued job sees it: the provider config it read when it started. */
const runWithSnapshot = (providerConfig: Record<string, unknown>, id = webhookId) =>
  formatAirtableInput({
    webhook: { id, providerConfig },
    workflow: { id: workflowId, userId: owner },
    body: {},
    headers: {},
    query: {},
    method: 'POST',
    requestId: generateId(),
  })

async function storedConfig(id = webhookId) {
  const [row] = await db
    .select({ providerConfig: webhook.providerConfig })
    .from(webhook)
    .where(eq(webhook.id, id))
  return row.providerConfig as Record<string, unknown>
}

/** Another Airtable webhook row on the fixture workflow. */
async function insertHook(
  providerConfig: Record<string, unknown>,
  state: { isActive?: boolean; archivedAt?: Date } = {}
) {
  const id = generateId()
  await db.insert(webhook).values({
    id,
    workflowId,
    blockId: `trigger-${id}`,
    path: `airtable-${id}`,
    provider: 'airtable',
    providerConfig,
    ...state,
  })
  return id
}

/** Responds to `/payloads` by the `cursor` the request asks from. */
function payloadsByCursor(pages: Record<string, () => Response>) {
  mockFetch.mockImplementation(async (url: string) => {
    const page = pages[new URL(url).searchParams.get('cursor') ?? '']
    if (!page) throw new Error(`Unexpected Airtable call: ${url}`)
    return page()
  })
}

beforeAll(async () => {
  const now = new Date()
  await db.insert(user).values({
    id: owner,
    name: 'Airtable Cursor',
    email: `${owner}@airtable-cursor.test`,
    emailVerified: true,
    createdAt: now,
    updatedAt: now,
  })
  await insertWorkspaceFixture(db, {
    id: workspaceId,
    name: 'Airtable Cursor',
    ownerId: owner,
    billedAccountUserId: owner,
  })
  await db.insert(workflow).values({
    id: workflowId,
    userId: owner,
    workspaceId,
    name: 'Airtable Cursor',
    lastSynced: now,
    createdAt: now,
    updatedAt: now,
  })
  await db.insert(webhook).values({
    id: webhookId,
    workflowId,
    blockId: 'trigger',
    path: `airtable-${generateId()}`,
    provider: 'airtable',
    providerConfig: userConfig,
  })
})

beforeEach(() => {
  mockFetch.mockReset()
})

afterAll(async () => {
  await deleteWorkspaceFixture(db, eq(workspace.id, workspaceId))
  await db.delete(user).where(eq(user.id, owner))
})

describe('airtable payload cursor claim', () => {
  it('gives the first payloads of a never-pinged webhook to exactly one of two overlapping runs', async () => {
    mockFetch.mockImplementation(async () => payloadPage(2))

    const results = await Promise.all([
      runWithSnapshot(resolvedConfig),
      runWithSnapshot(resolvedConfig),
    ])

    const delivered = results.filter((result) => result.input !== null)
    expect(delivered).toHaveLength(1)
    expect(delivered[0].input).toMatchObject({
      airtableChanges: [
        {
          recordId: 'recAAAAAAAAAAAAAA',
          changeType: 'updated',
          changedFields: { fldA: 'new', fldB: 'kept' },
          previousFields: { fldA: 'old' },
        },
      ],
    })
    expect(await storedConfig()).toEqual({ ...userConfig, externalWebhookCursor: 2 })
  })

  it('skips a run whose cursor another run already advanced', async () => {
    const snapshot = { ...resolvedConfig, externalWebhookCursor: 2 }
    mockFetch.mockImplementation(async () => payloadPage(3))

    const first = await runWithSnapshot(snapshot)
    const second = await runWithSnapshot(snapshot)

    expect(first.input).not.toBeNull()
    expect(second.input).toBeNull()
    expect(await storedConfig()).toEqual({ ...userConfig, externalWebhookCursor: 3 })
  })

  it('skips payloads listed from a hook the renewal cron has since replaced', async () => {
    const snapshot = { ...resolvedConfig, externalWebhookCursor: 3 }
    await db
      .update(webhook)
      .set({
        providerConfig: {
          ...userConfig,
          externalId: 'achBBBBBBBBBBBBBB',
          externalWebhookCursor: 3,
        },
      })
      .where(eq(webhook.id, webhookId))
    mockFetch.mockImplementation(async () => payloadPage(4))

    const result = await runWithSnapshot(snapshot)

    expect(result.input).toBeNull()
    expect(await storedConfig()).toMatchObject({
      externalId: 'achBBBBBBBBBBBBBB',
      externalWebhookCursor: 3,
    })
  })

  it('delivers payloads newer than a competing claim instead of dropping them', async () => {
    const id = await insertHook({ ...userConfig, externalWebhookCursor: 10 })
    const snapshot = { ...resolvedConfig, externalWebhookCursor: 10 }

    // Run A lists from 10 and claims payload 11.
    payloadsByCursor({ '10': () => payloadPage(11) })
    const first = await runWithSnapshot(snapshot, id)

    // Run B listed from 10 too, but after payload 12 arrived: it loses the claim to A.
    payloadsByCursor({
      '10': () => payloadPage(12, [11, 12]),
      '11': () => payloadPage(12, [12]),
    })
    const second = await runWithSnapshot(snapshot, id)

    const delivered = (result: Awaited<ReturnType<typeof runWithSnapshot>>) =>
      (
        (result.input as { payloads?: { baseTransactionNumber: number }[] } | null)?.payloads ?? []
      ).map((payload) => payload.baseTransactionNumber)
    expect(delivered(first)).toEqual([11])
    expect(delivered(second)).toEqual([12])
    expect(await storedConfig(id)).toMatchObject({ externalWebhookCursor: 12 })
  })
})

describe('airtable webhook renewal', () => {
  it.each([
    ['undeployed', { isActive: false }],
    ['archived', { archivedAt: new Date() }],
  ])('removes the replacement hook when the row was %s mid-renewal', async (_, state) => {
    const config = { ...resolvedConfig, externalId: 'achCCCCCCCCCCCCCC' }
    const id = await insertHook(config, state)
    const deleted: string[] = []
    mockFetch.mockImplementation(async (url: string, init?: RequestInit) => {
      if (init?.method === 'DELETE') {
        deleted.push(url.slice(url.lastIndexOf('/') + 1))
        return new Response('{}')
      }
      if (init?.method === 'POST') {
        return new Response(JSON.stringify({ id: 'achDDDDDDDDDDDDDD', macSecretBase64: 'bmV3' }))
      }
      return new Response(JSON.stringify({ webhooks: [] }))
    })

    const renewed = await renewal.renew({
      webhook: { id, path: `airtable-${id}`, providerConfig: config },
      requestId: generateId(),
    })

    expect(renewed).toBe(false)
    expect(deleted).toEqual(['achCCCCCCCCCCCCCC', 'achDDDDDDDDDDDDDD'])
    expect(await storedConfig(id)).toEqual(config)
  })
})
