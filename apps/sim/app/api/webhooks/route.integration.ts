/**
 * What the webhook endpoints answer with, through the real routes against real PostgreSQL: the
 * editor reads a deployed trigger's settings from them, and the trigger's keys and signing secrets
 * stay on the server.
 */
import { db } from '@sim/db'
import { permissions, user, webhook, workflow, workspace } from '@sim/db/schema'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { generateId } from '@sim/utils/id'
import { eq, inArray } from 'drizzle-orm'
import { NextRequest } from 'next/server'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ userId: '' }))
vi.mock('@/lib/auth', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/auth')>()),
  getSession: async () => ({ user: { id: state.userId }, session: { id: 'session-fixture' } }),
}))

import {
  getWebhookContract,
  listWebhooksByBlockContract,
  listWebhooksContract,
  updateWebhookContract,
} from '@/lib/api/contracts/webhooks'
import { GET as readWebhook, PATCH } from '@/app/api/webhooks/[id]/route'
import { GET as listWebhooks } from '@/app/api/webhooks/route'

const ownerId = generateId()
const editorId = generateId()
const viewerId = generateId()
const userIds = [ownerId, editorId, viewerId]
const workspaceId = generateId()
const workflowId = generateId()

const TYPED_KEY = 'api-token-typed-into-the-trigger'
const ISSUED_SECRET = 'signing-secret-issued-by-the-provider'
const BLOCK_ID = 'plane-trigger'

const settings = {
  triggerId: 'plane_project_created',
  autoRegister: true,
  triggerWorkspaceSlug: 'acme',
  projectId: 'project-1',
}
const storedConfig = {
  ...settings,
  triggerApiKey: TYPED_KEY,
  externalId: 'hook-1',
  webhookSecret: ISSUED_SECRET,
  subscriptionActivationPending: false,
}

let webhookId: string
let path: string

function request(url: string, method = 'GET', body?: unknown) {
  return new NextRequest(new URL(url, 'http://localhost:3000'), {
    method,
    ...(body ? { body: JSON.stringify(body) } : {}),
  })
}

async function answer(response: Response) {
  const text = await response.text()
  expect(text).not.toContain(TYPED_KEY)
  expect(text).not.toContain(ISSUED_SECRET)
  expect(response.ok).toBe(true)
  return JSON.parse(text)
}

const idContext = () => ({ params: Promise.resolve({ id: webhookId }) })

async function readByBlock(blockId = BLOCK_ID) {
  const body = await answer(
    await listWebhooks(request(`/api/webhooks?workflowId=${workflowId}&blockId=${blockId}`), {})
  )
  listWebhooksByBlockContract.response.schema.parse(body)
  expect(body.webhooks).toHaveLength(1)
  return body.webhooks[0].webhook
}

async function readFromWorkspaceList() {
  const body = await answer(await listWebhooks(request('/api/webhooks'), {}))
  listWebhooksContract.response.schema.parse(body)
  return body.webhooks.find((item: { webhook: { id: string } }) => item.webhook.id === webhookId)
    .webhook
}

async function readById() {
  const body = await answer(await readWebhook(request(`/api/webhooks/${webhookId}`), idContext()))
  getWebhookContract.response.schema.parse(body)
  return body.webhook.webhook
}

async function setActive(isActive: boolean) {
  const body = await answer(
    await PATCH(request(`/api/webhooks/${webhookId}`, 'PATCH', { isActive }), idContext())
  )
  updateWebhookContract.response.schema.parse(body)
  return body.webhook
}

const presented = () => ({
  id: webhookId,
  blockId: BLOCK_ID,
  provider: 'plane',
  path,
  isActive: true,
  providerConfig: settings,
})

async function readStoredConfig() {
  const [row] = await db
    .select({ providerConfig: webhook.providerConfig })
    .from(webhook)
    .where(eq(webhook.id, webhookId))
  return row.providerConfig
}

beforeAll(async () => {
  const now = new Date()
  await db.insert(user).values(
    userIds.map((id) => ({
      id,
      name: 'Webhook answers',
      email: `${id}@webhook-answers.test`,
      emailVerified: true,
      createdAt: now,
      updatedAt: now,
    }))
  )
  await insertWorkspaceFixture(db, {
    id: workspaceId,
    name: 'Webhook answers',
    ownerId,
    billedAccountUserId: ownerId,
  })
  await db.insert(permissions).values(
    (
      [
        [ownerId, 'admin'],
        [editorId, 'write'],
        [viewerId, 'read'],
      ] as const
    ).map(([userId, permissionType]) => ({
      id: generateId(),
      entityType: 'workspace',
      entityId: workspaceId,
      userId,
      permissionType,
    }))
  )
  await db.insert(workflow).values({
    id: workflowId,
    userId: ownerId,
    workspaceId,
    name: 'Webhook answers',
    lastSynced: now,
    createdAt: now,
    updatedAt: now,
  })
})

beforeEach(async () => {
  webhookId = generateId()
  path = `webhook-answers-${webhookId}`
  await db.delete(webhook).where(eq(webhook.workflowId, workflowId))
  await db.insert(webhook).values({
    id: webhookId,
    workflowId,
    blockId: BLOCK_ID,
    path,
    provider: 'plane',
    providerConfig: storedConfig,
  })
})

afterAll(async () => {
  await deleteWorkspaceFixture(db, eq(workspace.id, workspaceId))
  await db.delete(user).where(inArray(user.id, userIds))
})

describe.each([
  ['a viewer', viewerId],
  ['an editor', editorId],
])('for %s', (_role, userId) => {
  beforeEach(() => {
    state.userId = userId
  })

  it.each([
    ['the read by block', readByBlock],
    ['the read by id', readById],
    ['the list across workspaces', readFromWorkspaceList],
  ])('%s carries the trigger settings without its secrets', async (_name, read) => {
    expect(await read()).toEqual(presented())
  })
})

describe('a deployed trigger', () => {
  beforeEach(() => {
    state.userId = editorId
  })

  it('answers turning a trigger off and on again without its secrets', async () => {
    expect(await setActive(false)).toEqual({ ...presented(), isActive: false })
    expect(await setActive(true)).toEqual(presented())
    expect(await readStoredConfig()).toEqual(storedConfig)
  })

  it('carries what a trigger without its own path needs to show its URL', async () => {
    const blockId = 'quickbooks-trigger'
    await db.insert(webhook).values({
      id: generateId(),
      workflowId,
      blockId,
      path: null,
      routingKey: 'app-key:realm',
      provider: 'quickbooks',
      providerConfig: {
        triggerId: 'quickbooks_bill_events',
        credentialId: 'credential-1',
        quickBooksWebhookAppKey: 'app-key',
        eventTypes_quickbooks_bill_events: ['created'],
        userId: ownerId,
      },
    })
    expect((await readByBlock(blockId)).providerConfig).toEqual({
      triggerId: 'quickbooks_bill_events',
      credentialId: 'credential-1',
      quickBooksWebhookAppKey: 'app-key',
      eventTypes_quickbooks_bill_events: ['created'],
    })
  })

  it('keeps a stored setup script on the server', async () => {
    const blockId = 'google-forms-trigger'
    await db.insert(webhook).values({
      id: generateId(),
      workflowId,
      blockId,
      path: `google-forms-${webhookId}`,
      provider: 'google_forms',
      providerConfig: {
        triggerId: 'google_forms_webhook',
        triggerFormId: 'form-1',
        token: TYPED_KEY,
        setupScript: `const WEBHOOK_SECRET = '${ISSUED_SECRET}'`,
      },
    })
    expect((await readByBlock(blockId)).providerConfig).toEqual({
      triggerId: 'google_forms_webhook',
      triggerFormId: 'form-1',
    })
  })

  it('carries the settings its provider knows when Sim no longer has its trigger', async () => {
    await db
      .update(webhook)
      .set({
        providerConfig: {
          ...storedConfig,
          triggerId: 'plane_removed_trigger',
          credentialId: 'credential-1',
        },
      })
      .where(eq(webhook.id, webhookId))
    expect((await readByBlock()).providerConfig).toEqual({
      ...settings,
      triggerId: 'plane_removed_trigger',
      credentialId: 'credential-1',
    })
  })

  it('reaches the editor with the listed columns only, even from a server that sends them all', async () => {
    const [row] = await db.select().from(webhook).where(eq(webhook.id, webhookId))
    const sent = await Response.json({ webhooks: [{ webhook: row }] }).json()
    const { webhooks } = listWebhooksByBlockContract.response.schema.parse(sent)
    expect(Object.keys(presented())).toEqual(
      expect.arrayContaining(Object.keys(webhooks[0].webhook))
    )
  })
})
