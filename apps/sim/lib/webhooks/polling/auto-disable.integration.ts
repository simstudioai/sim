import { db } from '@sim/db'
import { user, webhook, workflow, workspace } from '@sim/db/schema'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { createLogger } from '@sim/logger'
import { generateId } from '@sim/utils/id'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const { mockNotifyWebhookAutoDisabled } = vi.hoisted(() => ({
  mockNotifyWebhookAutoDisabled: vi.fn(async () => {}),
}))
vi.mock('@/lib/webhooks/polling/disable-notifications', () => ({
  notifyWebhookAutoDisabled: mockNotifyWebhookAutoDisabled,
}))

import { CredentialRevokedError } from '@/lib/oauth/credential-revoked'
import {
  markWebhookFailed,
  markWebhookSuccess,
  recordPollSourceFailure,
} from '@/lib/webhooks/polling/utils'
import { MAX_CONSECUTIVE_FAILURES } from '@/triggers/constants'

const logger = createLogger('PollAutoDisableIntegration')
const owner = generateId()
const workspaceId = generateId()
const workflowId = generateId()

const CONFIG = { credentialId: 'credential-1', historyId: '4100' }

/** One active Gmail webhook on the fixture workflow; returns its id. */
async function insertWebhook(values: {
  failedCount?: number
  providerConfig?: Record<string, unknown> | null
}): Promise<string> {
  const id = generateId()
  await db.insert(webhook).values({
    id,
    workflowId,
    blockId: 'trigger',
    path: `poll-auto-disable-${id}`,
    provider: 'gmail',
    isActive: true,
    failedCount: values.failedCount ?? 0,
    providerConfig: values.providerConfig === undefined ? CONFIG : values.providerConfig,
  })
  return id
}

async function readWebhook(id: string) {
  const [row] = await db
    .select({
      isActive: webhook.isActive,
      failedCount: webhook.failedCount,
      providerConfig: webhook.providerConfig,
      disabledReason: webhook.disabledReason,
    })
    .from(webhook)
    .where(eq(webhook.id, id))
  return row
}

beforeAll(async () => {
  const now = new Date()
  await db.insert(user).values({
    id: owner,
    name: 'Poll auto-disable fixture',
    email: `${owner}@poll-auto-disable.test`,
    emailVerified: true,
    createdAt: now,
    updatedAt: now,
  })
  await insertWorkspaceFixture(db, [
    {
      id: workspaceId,
      name: 'Poll auto-disable fixture',
      ownerId: owner,
      billedAccountUserId: owner,
    },
  ])
  await db.insert(workflow).values({
    id: workflowId,
    userId: owner,
    workspaceId,
    name: 'Poll auto-disable fixture',
    lastSynced: now,
    createdAt: now,
    updatedAt: now,
    isDeployed: true,
  })
})

beforeEach(() => {
  mockNotifyWebhookAutoDisabled.mockClear()
})

afterAll(async () => {
  await deleteWorkspaceFixture(db, eq(workspace.id, workspaceId))
  await db.delete(user).where(eq(user.id, owner))
  await db.$client.end()
})

describe('markWebhookSuccess', () => {
  it('drops a recorded source backoff and resets the count, keeping the rest of the config', async () => {
    const id = await insertWebhook({
      failedCount: 3,
      providerConfig: {
        ...CONFIG,
        pollSourceFailures: 3,
        pollBackoffUntil: new Date(Date.now() + 60_000).toISOString(),
      },
    })

    await markWebhookSuccess(id, logger)

    const row = await readWebhook(id)
    expect(row.failedCount).toBe(0)
    expect(row.providerConfig).toEqual(CONFIG)
  })

  it('resets the count of a webhook with no config without touching it', async () => {
    const id = await insertWebhook({ failedCount: 2, providerConfig: null })

    await markWebhookSuccess(id, logger)

    expect(await readWebhook(id)).toMatchObject({ failedCount: 0, providerConfig: null })
  })
})

describe('auto-disable', () => {
  const revoked = new CredentialRevokedError('The google credential was revoked by the provider')

  it('turns a webhook off at once when its credential was revoked, telling its people once', async () => {
    const id = await insertWebhook({ failedCount: 1 })
    const webhookData = { id, providerConfig: CONFIG }

    await recordPollSourceFailure(webhookData, Date.now(), revoked, 'poll failed', logger)
    await recordPollSourceFailure(webhookData, Date.now(), revoked, 'poll failed', logger)

    expect(await readWebhook(id)).toMatchObject({
      isActive: false,
      failedCount: 1,
      disabledReason: 'credential_revoked',
    })
    expect(mockNotifyWebhookAutoDisabled).toHaveBeenCalledTimes(1)
    expect(mockNotifyWebhookAutoDisabled).toHaveBeenCalledWith({
      webhookId: id,
      reason: 'credential_revoked',
    })
  })

  it('tells its people once when consecutive failures turn it off', async () => {
    const id = await insertWebhook({ failedCount: MAX_CONSECUTIVE_FAILURES - 2 })

    await markWebhookFailed(id, logger)
    expect(mockNotifyWebhookAutoDisabled).not.toHaveBeenCalled()
    expect(await readWebhook(id)).toMatchObject({ isActive: true, disabledReason: null })

    await markWebhookFailed(id, logger)
    await markWebhookFailed(id, logger)

    expect(await readWebhook(id)).toMatchObject({
      isActive: false,
      disabledReason: 'consecutive_failures',
    })
    expect(mockNotifyWebhookAutoDisabled).toHaveBeenCalledTimes(1)
    expect(mockNotifyWebhookAutoDisabled).toHaveBeenCalledWith({
      webhookId: id,
      reason: 'consecutive_failures',
      failedCount: MAX_CONSECUTIVE_FAILURES,
    })
  })

  it('keeps the reason Sim recorded when the turned-off webhook reaches the failure limit later', async () => {
    const id = await insertWebhook({ failedCount: MAX_CONSECUTIVE_FAILURES - 1 })
    await recordPollSourceFailure(
      { id, providerConfig: CONFIG },
      Date.now(),
      revoked,
      'poll failed',
      logger
    )

    await markWebhookFailed(id, logger)

    expect(await readWebhook(id)).toMatchObject({
      isActive: false,
      disabledReason: 'credential_revoked',
    })
  })
})
