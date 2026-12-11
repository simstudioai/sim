/**
 * A capped payer's concurrent runs against real PostgreSQL and Redis: a run's model spend reaches
 * the ledger only with its log, so each run holds its worst case before a model call, and a run
 * whose call would take the payer past its limit together with the other runs' holds is stopped.
 */
import { db } from '@sim/db'
import {
  subscription,
  usageLog,
  user,
  userStats,
  workflow,
  workflowExecutionLogs,
  workflowExecutionSnapshots,
  workspace,
} from '@sim/db/schema'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { generateId } from '@sim/utils/id'
import { eq, inArray } from 'drizzle-orm'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { PRO_TRIAL_DAYS } from '@/lib/billing/constants'
import {
  type BillingAttributionSnapshot,
  resolveBillingAttribution,
  toBillingContext,
} from '@/lib/billing/core/attribution'
import { resetMidRunUsageCaches } from '@/lib/billing/core/mid-run-usage'
import {
  readSpendHoldEpoch,
  releaseSpendHold,
  reserveSpendHold,
} from '@/lib/billing/core/spend-holds'
import { syncUsageLimitsFromSubscription } from '@/lib/billing/core/usage'
import { recordUsage } from '@/lib/billing/core/usage-log'
import { executionLogger } from '@/lib/logs/execution/logger'
import { calculateCostSummary } from '@/lib/logs/execution/logging-factory'
import type { WorkflowState } from '@/lib/logs/types'
import type { ExecutionContext } from '@/executor/types'
import { executeProviderRequest } from '@/providers'
import { prepareConversationGeneration } from '@/providers/conversation-generation'
import {
  bindConversationRequestContext,
  captureProviderConversationStep,
} from '@/providers/conversation-history'
import { RunUsageLimitError } from '@/providers/run-usage-limit'
import type { ProviderRequest } from '@/providers/types'

/** The provider's network call: each test decides how it answers once the call is prepared. */
const { providerCall } = vi.hoisted(() => ({ providerCall: { fails: false } }))
vi.mock('@/providers/registry', async () => {
  const { prepareConversationGeneration } = await import('@/providers/conversation-generation')
  return {
    getProviderExecutor: async () => ({
      executeRequest: async (request: ProviderRequest) => {
        await prepareConversationGeneration(request, 'anthropic', {
          messages: [{ role: 'user', content: 'Write a long report.' }],
          max_tokens: request.maxTokens,
        })
        if (providerCall.fails) throw new Error('Provider unavailable')
        return { content: '', model: request.model }
      },
    }),
  }
})

vi.mock('@/lib/core/config/env-flags', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/core/config/env-flags')>()),
  isHosted: true,
  isBillingEnabled: true,
}))

/** A hosted model billed at $10 per million output tokens. */
const MODEL = 'claude-sonnet-5-5'
/** A call's worst case: the model's 128k output ceiling, $1.28 at list price. */
const MAX_OUTPUT_TOKENS = 128_000
/** What the payer may still spend: two calls' worst cases do not fit in it, one does. */
const HEADROOM_DOLLARS = 2
const DAY_MS = 86_400_000

const workflowState: WorkflowState = {
  blocks: {
    start: {
      id: 'start',
      type: 'starter',
      name: 'Start',
      position: { x: 0, y: 0 },
      subBlocks: {},
      outputs: {},
      enabled: true,
    },
  },
  edges: [],
  loops: {},
  parallels: {},
}

const userIds: string[] = []
const workspaceIds: string[] = []

interface Payer {
  workspaceId: string
  workflowId: string
  attribution: BillingAttributionSnapshot
}

/** A trial payer with its own workspace that has spent all but `headroomDollars`. */
async function createPayer(headroomDollars = HEADROOM_DOLLARS): Promise<Payer> {
  const userId = `spend-holds-${generateId()}`
  const workspaceId = generateId()
  const workflowId = generateId()
  const now = new Date()
  await db.insert(user).values({
    id: userId,
    name: 'Spend Holds',
    email: `${userId}@spend-holds.test`,
    emailVerified: true,
    createdAt: now,
    updatedAt: now,
  })
  await db.insert(userStats).values({ id: generateId(), userId })
  await db.insert(subscription).values({
    id: generateId(),
    plan: 'pro_6000',
    referenceId: userId,
    status: 'trialing',
    stripeSubscriptionId: `sub_${generateId()}`,
    periodStart: now,
    periodEnd: new Date(now.getTime() + PRO_TRIAL_DAYS * DAY_MS),
    trialStart: now,
    trialEnd: new Date(now.getTime() + PRO_TRIAL_DAYS * DAY_MS),
  })
  userIds.push(userId)
  await syncUsageLimitsFromSubscription(userId)
  await insertWorkspaceFixture(db, {
    id: workspaceId,
    name: 'Spend Holds',
    ownerId: userId,
    billedAccountUserId: userId,
  })
  workspaceIds.push(workspaceId)
  await db.insert(workflow).values({
    id: workflowId,
    userId,
    workspaceId,
    name: 'Spend Holds',
    lastSynced: now,
    createdAt: now,
    updatedAt: now,
  })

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
        source: 'workflow',
        description: 'Earlier spend',
        cost: Number(stats?.limit) - headroomDollars,
      },
    ],
  })
  return { workspaceId, workflowId, attribution }
}

/** A run of the payer's that has started its log, so its completion records what it spent. */
async function startRun(payer: Payer): Promise<ExecutionContext> {
  const executionId = generateId()
  await executionLogger.startWorkflowExecution({
    workflowId: payer.workflowId,
    workspaceId: payer.workspaceId,
    executionId,
    trigger: { type: 'api', source: 'api', timestamp: new Date().toISOString() },
    environment: {
      variables: {},
      workflowId: payer.workflowId,
      executionId,
      userId: payer.attribution.actorUserId,
      workspaceId: payer.workspaceId,
    },
    workflowState,
  })
  return {
    workflowId: payer.workflowId,
    workspaceId: payer.workspaceId,
    executionId,
    blockStates: new Map(),
    executedBlocks: new Set(),
    blockLogs: [],
    metadata: { duration: 0, billingAttribution: payer.attribution },
    environmentVariables: {},
    decisions: { router: new Map(), condition: new Map() },
    completedLoops: new Set(),
    activeExecutionPath: new Set(),
    unrecordedModelCost: { total: 0, spendHoldId: executionId },
  }
}

/** The run's next hosted model call reaching its provider, as every provider adapter starts it. */
async function startModelCall(
  run: ExecutionContext,
  options: { attachmentBytes?: number; promptCharacters?: number } = {}
): Promise<ProviderRequest> {
  const attachmentUrl = 'https://files.example.test/report.pdf'
  const request: ProviderRequest = {
    model: MODEL,
    maxTokens: MAX_OUTPUT_TOKENS,
    ...(options.attachmentBytes
      ? {
          messages: [
            {
              role: 'user',
              content: 'Summarize the attached report.',
              files: [
                {
                  id: generateId(),
                  name: 'report.pdf',
                  url: attachmentUrl,
                  size: options.attachmentBytes,
                  type: 'application/pdf',
                  key: 'report.pdf',
                },
              ],
            },
          ],
        }
      : {}),
  }
  bindConversationRequestContext(request, {
    executionContext: run,
    settledCost: { input: 0, output: 0, total: 0 },
  })
  await prepareConversationGeneration(request, 'anthropic', {
    messages: [
      {
        role: 'user',
        content: [
          { type: 'text', text: 'a'.repeat(options.promptCharacters ?? 1) },
          ...(options.attachmentBytes
            ? [{ type: 'document', source: { type: 'url', url: attachmentUrl } }]
            : []),
        ],
      },
    ],
    max_tokens: MAX_OUTPUT_TOKENS,
  })
  return request
}

/** The run's log completing, which records `spent` in the payer's ledger. */
async function completeRun(payer: Payer, run: ExecutionContext, spent: number): Promise<void> {
  await executionLogger.completeWorkflowExecution({
    executionId: run.executionId ?? '',
    endedAt: new Date().toISOString(),
    totalDurationMs: 5,
    costSummary: calculateCostSummary([], { baseExecutionCharge: spent }),
    finalOutput: {},
    traceSpans: [],
    status: 'completed',
    actorUserId: payer.attribution.actorUserId,
    billingAttribution: payer.attribution,
  })
}

beforeEach(() => {
  resetMidRunUsageCaches()
})

afterAll(async () => {
  if (workspaceIds.length > 0) {
    await db.delete(usageLog).where(inArray(usageLog.workspaceId, workspaceIds))
    await db
      .delete(workflowExecutionLogs)
      .where(inArray(workflowExecutionLogs.workspaceId, workspaceIds))
    const workflowIds = (
      await db
        .select({ id: workflow.id })
        .from(workflow)
        .where(inArray(workflow.workspaceId, workspaceIds))
    ).map((row) => row.id)
    if (workflowIds.length > 0) {
      await db
        .delete(workflowExecutionSnapshots)
        .where(inArray(workflowExecutionSnapshots.workflowId, workflowIds))
    }
    await deleteWorkspaceFixture(db, inArray(workspace.id, workspaceIds))
  }
  if (userIds.length > 0) {
    await db.delete(usageLog).where(inArray(usageLog.userId, userIds))
    await db.delete(subscription).where(inArray(subscription.referenceId, userIds))
    await db.delete(user).where(inArray(user.id, userIds))
  }
})

describe('a capped payer’s concurrent runs', () => {
  it('lets a lone run start a call whose worst case passes the headroom', async () => {
    const payer = await createPayer(1)
    const run = await startRun(payer)

    await expect(startModelCall(run)).resolves.toBeDefined()
  })

  it('stops a run whose call would pass the limit with another run’s call under way, and admits it once that run’s log records its spend', async () => {
    const payer = await createPayer()
    const first = await startRun(payer)
    const second = await startRun(payer)

    await startModelCall(first)
    await expect(startModelCall(second)).rejects.toBeInstanceOf(RunUsageLimitError)
    await completeRun(payer, first, 0.5)

    await expect(startModelCall(second)).resolves.toBeDefined()
  })

  it('holds every call a run has under way, so its parallel branches do not replace each other', async () => {
    const payer = await createPayer(3)
    const first = await startRun(payer)
    const second = await startRun(payer)

    await startModelCall(first)
    await startModelCall(first)
    await expect(startModelCall(second)).rejects.toBeInstanceOf(RunUsageLimitError)
  })

  it('holds the body of an attachment sent by reference, not just its URL', async () => {
    const payer = await createPayer(4)
    const first = await startRun(payer)
    const second = await startRun(payer)

    await startModelCall(first)
    await expect(startModelCall(second, { attachmentBytes: 3_000_000 })).rejects.toBeInstanceOf(
      RunUsageLimitError
    )
  })

  it('holds a caching model’s input at the cache-write premium', async () => {
    const payer = await createPayer(3.3)
    const first = await startRun(payer)
    const second = await startRun(payer)

    await startModelCall(first)
    await expect(startModelCall(second, { promptCharacters: 250_000 })).rejects.toBeInstanceOf(
      RunUsageLimitError
    )
  })

  it('drops a failed call’s hold, so another run is not refused over spend that never happened', async () => {
    const payer = await createPayer()
    const first = await startRun(payer)
    const second = await startRun(payer)

    providerCall.fails = true
    await expect(
      executeProviderRequest(
        'anthropic',
        { model: MODEL, maxTokens: MAX_OUTPUT_TOKENS },
        { executionContext: first, settledCost: { input: 0, output: 0, total: 0 } }
      )
    ).rejects.toThrow('Provider unavailable')
    providerCall.fails = false

    await expect(startModelCall(second)).resolves.toBeDefined()
  })

  it('lowers a settled call’s hold to what it cost, so another run is not refused between calls', async () => {
    const payer = await createPayer()
    const first = await startRun(payer)
    const second = await startRun(payer)

    const call = await startModelCall(first)
    await captureProviderConversationStep(
      call,
      'anthropic',
      { content: [] },
      { input: 10, output: 10 }
    )
    await expect(startModelCall(second)).resolves.toBeDefined()
  })

  it('leaves out a call that settles while the same run’s next call reads the ledger', async () => {
    const payer = await createPayer(3)
    const first = await startRun(payer)
    const second = await startRun(payer)

    const settling = await startModelCall(first)
    const next = startModelCall(first)
    await captureProviderConversationStep(
      settling,
      'anthropic',
      { content: [] },
      { input: 10, output: 10 }
    )
    await next

    await expect(startModelCall(second)).resolves.toBeDefined()
  })

  it('reads the headroom again when another run records its spend between the read and the hold', async () => {
    const payer = await createPayer()
    const { billingEntity } = payer.attribution
    const epoch = await readSpendHoldEpoch(billingEntity)
    await reserveSpendHold(billingEntity, { holderId: 'earlier-run', amount: 1 }, 2, epoch)

    await releaseSpendHold(billingEntity, 'earlier-run')

    expect(
      await reserveSpendHold(billingEntity, { holderId: 'later-run', amount: 1 }, 2, epoch)
    ).toBe('stale')
  })
})
