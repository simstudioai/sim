import { db } from '@sim/db'
import { user, webhook, workflow, workspace } from '@sim/db/schema'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { createLogger } from '@sim/logger'
import { createDeferred } from '@sim/testing/helpers/deferred'
import { generateId } from '@sim/utils/id'
import { eq, sql } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const { mockFetch, mockProcessEvent } = vi.hoisted(() => ({
  mockFetch: vi.fn(),
  mockProcessEvent: vi.fn(),
}))
vi.mock('@/lib/knowledge/documents/secure-fetch.server', () => ({ fetchWithRetry: mockFetch }))
vi.mock('@/lib/webhooks/processor', () => ({ processPolledWebhookEvent: mockProcessEvent }))
vi.mock('@/lib/webhooks/polling/utils', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/webhooks/polling/utils')>()),
  resolveOAuthCredential: async () => 'access-token',
}))

import { getRedisClient } from '@/lib/core/config/redis'
import { outlookPollingHandler } from '@/lib/webhooks/polling/outlook'
import { POLL_ATTACHMENT_TIMEOUT_MS } from '@/lib/webhooks/polling/utils'

const owner = generateId()
const workspaceId = generateId()
const workflowId = generateId()

const STARTED_AT = Date.parse('2026-12-18T09:00:00.000Z')
const MINUTE = 60_000

let webhookId: string
/** What Graph lists, as each email is received. */
let mailbox: { id: string; internetMessageId?: string; receivedDateTime: string }[]

beforeAll(async () => {
  const now = new Date()
  await db.insert(user).values({
    id: owner,
    name: 'Outlook polling fixture',
    email: `${owner}@outlook-polling.test`,
    emailVerified: true,
    createdAt: now,
    updatedAt: now,
  })
  await insertWorkspaceFixture(db, {
    id: workspaceId,
    name: 'Outlook polling fixture',
    ownerId: owner,
    billedAccountUserId: owner,
  })
  await db.insert(workflow).values({
    id: workflowId,
    userId: owner,
    workspaceId,
    name: 'Outlook polling fixture',
    lastSynced: now,
    createdAt: now,
    updatedAt: now,
    isDeployed: true,
  })
})

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  mockFetch.mockImplementation(async (input: string) => {
    const since = Date.parse(
      new URL(input).searchParams.get('$filter')?.replace('receivedDateTime ge ', '') ?? ''
    )
    return Response.json({
      value: mailbox.filter(({ receivedDateTime }) => {
        const receivedAt = Date.parse(receivedDateTime)
        return receivedAt >= since && receivedAt <= Date.now()
      }),
    })
  })
  webhookId = generateId()
  await db.insert(webhook).values({
    id: webhookId,
    workflowId,
    blockId: 'trigger',
    path: `outlook-polling-${webhookId}`,
    provider: 'outlook',
    providerConfig: { lastCheckedTimestamp: new Date(STARTED_AT - MINUTE).toISOString() },
  })
})

afterEach(() => {
  vi.useRealTimers()
})

afterAll(async () => {
  await deleteWorkspaceFixture(db, eq(workspace.id, workspaceId))
  await db.delete(user).where(eq(user.id, owner))
  await db.$client.end()
})

/** Polls the webhook as a tick starting at `at` would, from what earlier polls stored. */
async function pollAt(at: number) {
  vi.setSystemTime(at)
  const [entry] = await db
    .select({ webhook, workflow })
    .from(webhook)
    .innerJoin(workflow, eq(webhook.workflowId, workflow.id))
    .where(eq(webhook.id, webhookId))
  return outlookPollingHandler.pollWebhook({
    webhookData: entry.webhook,
    workflowData: entry.workflow,
    requestId: generateId(),
    logger: createLogger('OutlookPollingIntegration'),
  })
}

describe('an Outlook poll whose process dies while handing over an email', () => {
  it('holds up no other mail, and the email runs once its claim runs out', async () => {
    mailbox = [
      { id: 'interrupted', receivedDateTime: '2026-12-18T08:59:30Z' },
      { id: 'waiting', receivedDateTime: '2026-12-18T08:59:40Z' },
      { id: 'newer', receivedDateTime: '2026-12-18T09:02:00Z' },
    ]
    const ran: string[] = []
    const handOver = async (_webhook: unknown, _workflow: unknown, body: object) => {
      ran.push((body as { email: { id: string } }).email.id)
      return { success: true }
    }

    const interrupted = new Promise<void>((reached) => {
      mockProcessEvent.mockImplementationOnce(() => {
        reached()
        return new Promise(() => {})
      })
    })
    void pollAt(STARTED_AT)
    await interrupted
    mockProcessEvent.mockImplementation(handOver)

    await expect(pollAt(STARTED_AT + 3 * MINUTE)).resolves.toBe('success')
    expect(ran).toEqual(['waiting', 'newer'])

    const claim = `idempotency:polling:outlook:${webhookId}:interrupted`
    const claimExpiresInMs = await getRedisClient().pttl(claim)
    expect(claimExpiresInMs).toBeGreaterThan(POLL_ATTACHMENT_TIMEOUT_MS)
    expect(claimExpiresInMs).toBeLessThanOrEqual(60 * MINUTE)
    await getRedisClient().del(claim)

    await pollAt(STARTED_AT + 61 * MINUTE)
    await pollAt(STARTED_AT + 62 * MINUTE)

    expect(ran).toEqual(['waiting', 'newer', 'interrupted'])
  }, 15_000)
})

describe('an Outlook poll still running when its trigger is turned back on', () => {
  it('keeps the position the switch set, so mail from the pause does not run', async () => {
    mailbox = [
      {
        id: 'before',
        internetMessageId: '<before@example.com>',
        receivedDateTime: '2026-12-18T08:59:30Z',
      },
      {
        id: 'paused',
        internetMessageId: '<paused@example.com>',
        receivedDateTime: '2026-12-18T09:30:00Z',
      },
    ]
    const ran: string[] = []
    const handover = createDeferred<{ success: boolean }>()
    mockProcessEvent.mockImplementation((_webhook, _workflow, { email }) => {
      ran.push(email.id)
      return handover.promise
    })
    const poll = pollAt(STARTED_AT)
    await vi.waitFor(() => expect(ran).toEqual(['before']))

    const enabledAt = STARTED_AT + 60 * MINUTE
    vi.setSystemTime(enabledAt)
    await db
      .update(webhook)
      .set({ providerConfig: { lastCheckedTimestamp: new Date(enabledAt).toISOString() } })
      .where(eq(webhook.id, webhookId))
    handover.resolve({ success: true })
    await poll

    const [saved] = await db
      .select({ providerConfig: webhook.providerConfig })
      .from(webhook)
      .where(eq(webhook.id, webhookId))
    const position = (saved.providerConfig as { lastCheckedTimestamp: string }).lastCheckedTimestamp
    expect(Date.parse(position)).toBe(enabledAt)
    await pollAt(enabledAt + 2 * MINUTE)
    expect(ran).toEqual(['before'])
  }, 15_000)
})

describe('two Outlook polls of one trigger that finish together', () => {
  it('both keep what they handled, so emails the workflow moved do not run again', async () => {
    mailbox = [
      {
        id: 'first',
        internetMessageId: '<first@example.com>',
        receivedDateTime: '2026-12-18T08:59:30Z',
      },
      {
        id: 'second',
        internetMessageId: '<second@example.com>',
        receivedDateTime: '2026-12-18T09:02:00Z',
      },
    ]
    const ran: string[] = []
    const handovers = createDeferred<{ success: boolean }>()
    mockProcessEvent.mockImplementation((_webhook, _workflow, { email }) => {
      ran.push(email.id)
      return handovers.promise
    })
    const polls = [pollAt(STARTED_AT)]
    await vi.waitFor(() => expect(ran).toEqual(['first']))
    polls.push(pollAt(STARTED_AT + 3 * MINUTE))
    await vi.waitFor(() => expect(ran).toEqual(['first', 'second']))

    const locked = createDeferred<void>()
    const unlock = createDeferred<void>()
    const holder = db.transaction(async (tx) => {
      await tx
        .select({ id: webhook.id })
        .from(webhook)
        .where(eq(webhook.id, webhookId))
        .for('update')
      locked.resolve()
      await unlock.promise
    })
    await locked.promise
    for (const email of mailbox) email.id += '-moved'
    handovers.resolve({ success: true })
    await vi.waitFor(async () => {
      const [{ waiting }] = await db.execute<{ waiting: number }>(
        sql`SELECT count(*)::int AS waiting FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`
      )
      expect(waiting).toBe(2)
    })
    unlock.resolve()
    await Promise.all([holder, ...polls])

    await pollAt(STARTED_AT + 4 * MINUTE)

    expect(ran).toEqual(['first', 'second'])
  }, 15_000)
})
