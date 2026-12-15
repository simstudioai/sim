/**
 * Chat's video tool against real PostgreSQL and Redis, with only fal, Trigger.dev and the Chat
 * worker stubbed. fal records a video's charge minutes after it finishes, so a capped payer's
 * video holds its highest list price before fal starts it: parallel videos start only while their
 * holds fit the payer's remaining allowance, and a finished video's hold stands until both fal's
 * receipt is billed and Chat's own charge for the video has been delivered.
 */
import { db } from '@sim/db'
import {
  copilotServiceUsage,
  permissions,
  usageLog,
  user,
  userStats,
  workspace,
} from '@sim/db/schema'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { createDeferred, type Deferred } from '@sim/testing/helpers/deferred'
import { generateId } from '@sim/utils/id'
import { and, eq, inArray } from 'drizzle-orm'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  type BillingAttributionSnapshot,
  resolveBillingAttribution,
  toBillingContext,
} from '@/lib/billing/core/attribution'
import { resetMidRunUsageCaches } from '@/lib/billing/core/mid-run-usage'
import { syncUsageLimitsFromSubscription } from '@/lib/billing/core/usage'
import { recordUsage } from '@/lib/billing/core/usage-log'
import { withToolServiceMeter } from '@/lib/mothership/billing/service-meter'
import { finishServiceUsage } from '@/lib/mothership/billing/service-store'
import type { ServerToolContext } from '@/lib/mothership/tools/server/base-tool'
import { generateVideoServerTool } from '@/lib/mothership/tools/server/media/generate-video'
import { type FalAICostSettlementPayload, settleFalAICost } from '@/lib/tools/falai-settlement'
import { ResolvedSecretTraceRegistry } from '@/executor/utils/resolved-secret-trace-registry'

interface FalQueueResult {
  requestId: string
  data: Record<string, unknown>
}

const { falQueue, mockTrigger } = vi.hoisted(() => ({
  /** Each request fal is asked to start: the test answers it, or fal fails it at once. */
  falQueue: { requests: [] as Array<Deferred<FalQueueResult>>, failsAtOnce: false },
  mockTrigger: vi.fn(),
}))

vi.mock('@/lib/core/config/env-flags', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/core/config/env-flags')>()),
  isHosted: true,
  isBillingEnabled: true,
  isTriggerDevEnabled: true,
}))

vi.mock('@/lib/core/config/env', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/core/config/env')>()
  return { ...actual, env: { ...actual.env, TRIGGER_SECRET_KEY: 'tr_test_key' } }
})

vi.mock('@trigger.dev/sdk', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@trigger.dev/sdk')>()),
  tasks: { trigger: mockTrigger },
}))

vi.mock('@/lib/core/async-jobs/region', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/core/async-jobs/region')>()),
  resolveTriggerRegion: async () => 'us-east-1',
}))

vi.mock('@/lib/media/falai', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/media/falai')>()),
  getFalApiKey: () => ({ apiKey: 'fal-hosted-key', envVarName: HOSTED_KEY_ENV_VAR }),
  runFalQueue: () => {
    const request = createDeferred<FalQueueResult>()
    falQueue.requests.push(request)
    if (falQueue.failsAtOnce) request.reject(new Error('fal failed'))
    return request.promise
  },
  downloadFalMedia: async () => {
    throw new Error('download stopped')
  },
}))

const HOSTED_KEY_ENV_VAR = 'FALAI_API_KEY_1'
/** veo-3.1-fast at its defaults (8 s, 720p, with audio): $0.15 a second on fal's price list. */
const VIDEO = { prompt: 'a lighthouse at dusk', model: 'veo-3.1-fast' }
const VIDEO_LIST_PRICE = 1.2

/** fal's recorded charges by request, in nano-dollars, as its billing-events API answers. */
const falReceipts = new Map<string, number>()

const userIds: string[] = []
const workspaceIds: string[] = []
const streamIds: string[] = []

interface Payer {
  workspaceId: string
  attribution: BillingAttributionSnapshot
}

/**
 * A free payer holding prepaid credit, which may use Sim's fal key and whose limit is a hard cap,
 * with its own workspace that has spent all but `headroomDollars`.
 */
async function createPayer(headroomDollars: number): Promise<Payer> {
  const userId = `chat-video-hold-${generateId()}`
  const workspaceId = generateId()
  const now = new Date()
  await db.insert(user).values({
    id: userId,
    name: 'Chat Video Hold',
    email: `${userId}@chat-video-hold.test`,
    emailVerified: true,
    createdAt: now,
    updatedAt: now,
  })
  await db.insert(userStats).values({ id: generateId(), userId, creditBalance: '10' })
  userIds.push(userId)
  await syncUsageLimitsFromSubscription(userId)
  await insertWorkspaceFixture(db, {
    id: workspaceId,
    name: 'Chat Video Hold',
    ownerId: userId,
    billedAccountUserId: userId,
  })
  await db.insert(permissions).values({
    id: generateId(),
    userId,
    entityType: 'workspace',
    entityId: workspaceId,
    permissionType: 'admin',
  })
  workspaceIds.push(workspaceId)

  const attribution = await resolveBillingAttribution({ actorUserId: userId, workspaceId })
  const [stats] = await db
    .select({ limit: userStats.currentUsageLimit })
    .from(userStats)
    .where(eq(userStats.userId, userId))
  const { billingEntity, billingPeriod } = toBillingContext(attribution)
  await recordUsage({
    userId,
    workspaceId,
    billingEntity,
    billingPeriod,
    entries: [
      {
        category: 'model',
        source: 'copilot',
        description: 'Earlier spend',
        cost: Number(stats?.limit) - headroomDollars,
      },
    ],
  })
  return { workspaceId, attribution }
}

/** The context the Copilot pipeline builds for one of the payer's tool calls. */
function chatContext(payer: Payer): ServerToolContext {
  return {
    userId: payer.attribution.actorUserId,
    workspaceId: payer.workspaceId,
    toolCallId: generateId(),
    copilotToolExecution: true,
    resolvedSecretTraceRegistry: new ResolvedSecretTraceRegistry([]),
    billingAttribution: payer.attribution,
  }
}

function generateVideo(payer: Payer) {
  return generateVideoServerTool.execute(
    { ...VIDEO, outputs: { files: [{ path: `files/${generateId()}.mp4`, mode: 'create' }] } },
    chatContext(payer)
  )
}

/**
 * A video under the meter Chat's tool executor runs it in, which saves its charge as a receipt
 * for delivery to the Chat worker. The worker is unreachable, so the receipt stays undelivered.
 */
function generateMeteredVideo(payer: Payer) {
  const streamId = generateId()
  streamIds.push(streamId)
  return withToolServiceMeter(
    {
      userId: payer.attribution.actorUserId,
      workflowId: '',
      workspaceId: payer.workspaceId,
      copilotToolExecution: true,
      messageId: streamId,
      toolCallId: generateId(),
      mothershipBaseURL: 'http://127.0.0.1:9',
    },
    () => generateVideo(payer)
  )
}

beforeEach(() => {
  resetMidRunUsageCaches()
  falQueue.requests.length = 0
  falQueue.failsAtOnce = false
  mockTrigger.mockReset().mockResolvedValue({ id: 'run_settlement' })
  vi.stubEnv(HOSTED_KEY_ENV_VAR, 'fal-hosted-key')
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL) => {
      const url = new URL(String(input))
      if (url.pathname !== '/v1/models/billing-events') throw new Error('Unreachable host')
      const requestId = url.searchParams.get('request_id') ?? ''
      const nanoUsd = falReceipts.get(requestId)
      return Response.json({
        billing_events:
          nanoUsd === undefined
            ? []
            : [
                {
                  request_id: requestId,
                  endpoint_id: 'fal-ai/veo3.1/fast',
                  cost_estimate_nano_usd: nanoUsd,
                },
              ],
      })
    })
  )
})

afterAll(async () => {
  if (streamIds.length > 0) {
    await db.delete(copilotServiceUsage).where(inArray(copilotServiceUsage.streamId, streamIds))
  }
  if (workspaceIds.length > 0) {
    await db.delete(usageLog).where(inArray(usageLog.workspaceId, workspaceIds))
    await db.delete(permissions).where(inArray(permissions.entityId, workspaceIds))
    await deleteWorkspaceFixture(db, inArray(workspace.id, workspaceIds))
  }
  if (userIds.length > 0) {
    await db.delete(usageLog).where(inArray(usageLog.userId, userIds))
    await db.delete(user).where(inArray(user.id, userIds))
  }
})

describe('a capped payer’s Chat videos on Sim’s fal key', () => {
  it('starts only the parallel videos whose list prices fit the remaining allowance, and frees a failed video’s hold', async () => {
    // Two $1.20 videos fit in $2.50; a third does not.
    const payer = await createPayer(2.5)
    const answered: Array<Awaited<ReturnType<typeof generateVideo>>> = []

    const videos = Array.from({ length: 7 }, () =>
      generateVideo(payer).then((result) => {
        answered.push(result)
        return result
      })
    )
    // A refused video answers at once; a started one waits on fal.
    await vi.waitFor(() => expect(falQueue.requests.length + answered.length).toBe(7))

    expect(falQueue.requests).toHaveLength(2)
    expect(answered).toHaveLength(5)
    for (const refusal of answered) {
      expect(refusal).toMatchObject({ success: false, retryable: false })
      expect(refusal.message).toContain(`$${VIDEO_LIST_PRICE.toFixed(2)}`)
    }

    for (const request of falQueue.requests) request.reject(new Error('fal failed'))
    await Promise.all(videos)

    // Neither failed video spent anything, so their holds are gone and the next video starts.
    falQueue.failsAtOnce = true
    await generateVideo(payer)
    expect(falQueue.requests).toHaveLength(3)
  })

  it('keeps a finished video’s hold until fal’s receipt is billed and Chat’s own charge is delivered', async () => {
    // One $1.20 video fits in $2; two do not.
    const payer = await createPayer(2)

    const first = generateMeteredVideo(payer)
    await vi.waitFor(() => expect(falQueue.requests).toHaveLength(1))
    const requestId = `fal-request-${generateId()}`
    falQueue.requests[0]?.resolve({
      requestId,
      data: { video: { url: 'https://media.example/out.mp4' } },
    })
    // fal has finished the video but not recorded its charge, and the download then fails.
    expect(await first).toMatchObject({ success: false })

    expect(mockTrigger).toHaveBeenCalledTimes(1)
    const payload = mockTrigger.mock.calls[0]?.[1] as FalAICostSettlementPayload
    expect(payload.requestId).toBe(requestId)
    expect(payload.billedProviderCostDollars).toBeCloseTo(0.8 * VIDEO_LIST_PRICE, 6)

    // Until fal's receipt is billed, the finished video still holds its list price.
    falQueue.failsAtOnce = true
    expect(await generateVideo(payer)).toMatchObject({ success: false, retryable: false })
    expect(falQueue.requests).toHaveLength(1)

    // fal's charge is billed, but Chat's own charge for the video has not reached the ledger.
    falReceipts.set(requestId, VIDEO_LIST_PRICE * 1_000_000_000)
    expect(await settleFalAICost(payload)).toBe('undelivered')
    expect(await generateVideo(payer)).toMatchObject({ success: false, retryable: false })
    expect(falQueue.requests).toHaveLength(1)

    // The worker acknowledges Chat's charge; the retried settlement bills fal's shortfall once.
    await finishServiceUsage(payload.chargeReceiptId ?? '')
    expect(await settleFalAICost(payload)).toBe('charged')
    const settlements = await db
      .select({ cost: usageLog.cost })
      .from(usageLog)
      .where(
        and(
          eq(usageLog.userId, payer.attribution.actorUserId),
          eq(usageLog.description, `fal exact cost settlement: ${payload.endpointId}`)
        )
      )
    expect(settlements).toHaveLength(1)
    expect(Number(settlements[0]?.cost)).toBeCloseTo(0.2 * VIDEO_LIST_PRICE, 6)

    // Chat's own charge reaches the ledger only through the worker, stubbed here, so the next
    // video measures the released hold alone.
    await generateVideo(payer)
    expect(falQueue.requests).toHaveLength(2)
  })

  it('leaves a finished video’s hold to expire when its settlement cannot be scheduled', async () => {
    const payer = await createPayer(2)
    mockTrigger.mockRejectedValueOnce(new Error('Trigger.dev unavailable'))

    const first = generateVideo(payer)
    await vi.waitFor(() => expect(falQueue.requests).toHaveLength(1))
    falQueue.requests[0]?.resolve({
      requestId: `fal-request-${generateId()}`,
      data: { video: { url: 'https://media.example/out.mp4' } },
    })
    expect(await first).toMatchObject({ success: false })

    // Nothing will bill the rest of fal's charge, so the hold is not released early.
    falQueue.failsAtOnce = true
    expect(await generateVideo(payer)).toMatchObject({ success: false, retryable: false })
    expect(falQueue.requests).toHaveLength(1)
  })
})
