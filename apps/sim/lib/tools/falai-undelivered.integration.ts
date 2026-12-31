/**
 * Hosted fal jobs that complete but never reach the workflow, against a real usage ledger: fal has
 * charged Sim's key, so the run's payer is billed what fal charged. Runs the real tool executor;
 * only fal's HTTP API, file storage, the Trigger.dev client and the deployment flags are stubbed.
 */
import { db } from '@sim/db'
import {
  permissions,
  subscription,
  usageLog,
  user,
  userStats,
  workflow,
  workspace,
} from '@sim/db/schema'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { generateId } from '@sim/utils/id'
import { eq, inArray } from 'drizzle-orm'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { resolveBillingAttribution } from '@/lib/billing/core/attribution'
import { waitForInFlightWork } from '@/lib/execution/in-flight-work'
import { observeServiceCosts } from '@/lib/mothership/billing/service-observer'
import { settleFalAICost } from '@/lib/tools/falai-settlement'
import { executeTool } from '@/tools'

const { mockUploadExecutionFile, mockTrigger } = vi.hoisted(() => {
  process.env.TRIGGER_SECRET_KEY = 'trigger-fixture-key'
  return { mockUploadExecutionFile: vi.fn(), mockTrigger: vi.fn() }
})

vi.mock('@/lib/core/config/env-flags', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/core/config/env-flags')>()),
  isHosted: true,
  isBillingEnabled: true,
  isTriggerDevEnabled: true,
}))

vi.mock('@/lib/uploads/contexts/execution', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/uploads/contexts/execution')>()),
  uploadExecutionFile: mockUploadExecutionFile,
}))

vi.mock('@trigger.dev/sdk', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@trigger.dev/sdk')>()),
  tasks: { trigger: mockTrigger },
}))

vi.mock('@/lib/core/security/input-validation.server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/core/security/input-validation.server')>()),
  validateUrlWithDNS: async () => ({ isValid: true, resolvedIP: '93.184.216.34' }),
  secureFetchWithPinnedIP: (url: string) => fetch(url),
}))

const DAY_MS = 86_400_000
const FAL_CHARGE_DOLLARS = 0.4
const userIds: string[] = []
const workspaceIds: string[] = []

/** A paid payer's workspace, with the attribution a run in it is admitted under. */
async function createPaidRun() {
  const userId = `falai-undelivered-user-${generateId()}`
  const workspaceId = generateId()
  const now = new Date()
  await db.insert(user).values({
    id: userId,
    name: 'Fal Undelivered Test',
    email: `${userId}@falai-undelivered.test`,
    emailVerified: true,
    createdAt: now,
    updatedAt: now,
  })
  userIds.push(userId)
  await db.insert(userStats).values({ id: generateId(), userId })
  await insertWorkspaceFixture(db, {
    id: workspaceId,
    ownerId: userId,
    billedAccountUserId: userId,
    name: 'Fal undelivered workspace',
  })
  workspaceIds.push(workspaceId)
  await db.insert(permissions).values({
    id: generateId(),
    userId,
    entityType: 'workspace',
    entityId: workspaceId,
    permissionType: 'admin',
  })
  await db.insert(subscription).values({
    id: generateId(),
    plan: 'pro_6000',
    referenceId: userId,
    status: 'active',
    stripeSubscriptionId: `sub_${generateId()}`,
    periodStart: new Date(now.getTime() - DAY_MS),
    periodEnd: new Date(now.getTime() + 13 * DAY_MS),
  })
  const workflowId = generateId()
  await db.insert(workflow).values({
    id: workflowId,
    userId,
    workspaceId,
    name: 'Fal undelivered workflow',
    lastSynced: now,
    createdAt: now,
    updatedAt: now,
  })
  const billingAttribution = await resolveBillingAttribution({ actorUserId: userId, workspaceId })
  return { userId, workspaceId, workflowId, executionId: generateId(), billingAttribution }
}

type PaidRun = Awaited<ReturnType<typeof createPaidRun>>

const JOBS = {
  video_falai: { provider: 'falai', model: 'veo-3.1', prompt: 'a lighthouse at dusk' },
  image_generate: { provider: 'falai', model: 'nano-banana-2', prompt: 'a lighthouse at dusk' },
} as const

function runTool(
  toolId: keyof typeof JOBS,
  run: PaidRun,
  params: Record<string, unknown> = {},
  options: { signal?: AbortSignal; copilotToolExecution?: boolean } = {}
) {
  const operationContext = {
    userId: run.userId,
    workspaceId: run.workspaceId,
    workflowId: run.workflowId,
    executionId: run.executionId,
    billingAttribution: run.billingAttribution,
    copilotToolExecution: options.copilotToolExecution,
  }
  return executeTool(
    toolId,
    { ...JOBS[toolId], ...params, _context: operationContext },
    { operationContext, signal: options.signal }
  )
}

/** fal's billing-events answer once it has recorded the charge for `requestId`. */
function billingEvents(requestId: string) {
  return Response.json({
    billing_events: [
      {
        request_id: requestId,
        endpoint_id: 'fal-ai/fixture',
        cost_estimate_nano_usd: Math.round(FAL_CHARGE_DOLLARS * 1_000_000_000),
      },
    ],
  })
}

/** fal completing a job, with its charge already recorded or still missing. */
function stubFal(options: { recorded: boolean; onResult?: () => void }) {
  const requestId = `fal-request-${generateId()}`
  const media = { url: 'data:video/mp4;base64,bWVkaWE=' }
  vi.stubGlobal('fetch', async (input: string | URL) => {
    const { pathname } = new URL(input)
    if (pathname.endsWith('/billing-events')) {
      return options.recorded ? billingEvents(requestId) : Response.json({ billing_events: [] })
    }
    if (pathname.endsWith('/estimate')) return Response.json({ total_cost: 0.25 })
    if (pathname.endsWith('/status')) return Response.json({ status: 'COMPLETED' })
    if (pathname.includes('/requests/')) {
      options.onResult?.()
      return Response.json({ video: media, images: [media] })
    }
    return Response.json({ request_id: requestId })
  })
}

function ledgerRows(run: PaidRun) {
  return db
    .select({
      cost: usageLog.cost,
      source: usageLog.source,
      category: usageLog.category,
      workspaceId: usageLog.workspaceId,
      executionId: usageLog.executionId,
      billingEntityId: usageLog.billingEntityId,
    })
    .from(usageLog)
    .where(eq(usageLog.userId, run.userId))
}

async function billedDollars(run: PaidRun): Promise<number> {
  return (await ledgerRows(run)).reduce((total, row) => total + Number(row.cost), 0)
}

beforeEach(() => {
  vi.stubEnv('FALAI_API_KEY_COUNT', '1')
  vi.stubEnv('FALAI_API_KEY_1', 'hosted-fixture-key')
  mockUploadExecutionFile.mockReset().mockRejectedValue(new Error('storage unavailable'))
  mockTrigger.mockReset().mockResolvedValue({ id: 'run-1' })
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

afterAll(async () => {
  if (userIds.length > 0) await db.delete(usageLog).where(inArray(usageLog.userId, userIds))
  if (workspaceIds.length > 0) {
    await db.delete(workflow).where(inArray(workflow.workspaceId, workspaceIds))
    await db.delete(permissions).where(inArray(permissions.entityId, workspaceIds))
    await deleteWorkspaceFixture(db, inArray(workspace.id, workspaceIds))
  }
  if (userIds.length > 0) {
    await db.delete(subscription).where(inArray(subscription.referenceId, userIds))
    await db.delete(user).where(inArray(user.id, userIds))
  }
})

describe('a hosted fal job the workflow never receives', () => {
  it.each(['video_falai', 'image_generate'] as const)(
    "bills the run's payer what fal charged when %s cannot be stored",
    async (toolId) => {
      const run = await createPaidRun()
      stubFal({ recorded: true })

      const chatReconciliations: string[] = []

      const result = await observeServiceCosts(
        async () => {},
        () => runTool(toolId, run),
        async (error) => {
          chatReconciliations.push(error)
        }
      )

      expect(result.success).toBe(false)
      expect(mockUploadExecutionFile).toHaveBeenCalledOnce()
      expect(chatReconciliations).toEqual([])
      const rows = await ledgerRows(run)
      expect(rows).toHaveLength(1)
      expect(Number(rows[0].cost)).toBeCloseTo(FAL_CHARGE_DOLLARS, 6)
      expect(rows[0]).toMatchObject({
        source: 'workflow',
        category: 'tool',
        workspaceId: run.workspaceId,
        executionId: run.executionId,
        billingEntityId: run.userId,
      })
    }
  )

  it('bills a job that completes as the run is stopped', async () => {
    const run = await createPaidRun()
    const stop = new AbortController()
    stubFal({ recorded: true, onResult: () => stop.abort() })

    const result = await runTool('video_falai', run, {}, { signal: stop.signal })

    expect(result.success).toBe(false)
    expect(await billedDollars(run)).toBeCloseTo(FAL_CHARGE_DOLLARS, 6)
  })

  it('keeps a stopped run waiting until the abandoned job is billed', async () => {
    const run = await createPaidRun()
    const stop = new AbortController()
    stubFal({ recorded: true, onResult: () => stop.abort() })

    const abandoned = runTool('video_falai', run, {}, { signal: stop.signal })
    await new Promise<void>((resolve) => stop.signal.addEventListener('abort', () => resolve()))
    await waitForInFlightWork(run.executionId)

    expect(await billedDollars(run)).toBeCloseTo(FAL_CHARGE_DOLLARS, 6)
    await abandoned
  })

  it('bills only what fal records when the charge is not recorded yet', async () => {
    const run = await createPaidRun()
    stubFal({ recorded: false })

    await runTool('video_falai', run)

    expect(await ledgerRows(run)).toHaveLength(0)
    expect(mockTrigger).toHaveBeenCalledOnce()
    const payload = mockTrigger.mock.calls[0][1]
    vi.stubGlobal('fetch', async () => billingEvents(payload.requestId))
    expect(await settleFalAICost(payload)).toBe('charged')
    expect(await settleFalAICost(payload)).toBe('charged')
    expect(await billedDollars(run)).toBeCloseTo(FAL_CHARGE_DOLLARS, 6)
  })
})

describe('a fal job that must not be billed as undelivered', () => {
  it('leaves a delivered job to the cost on its result', async () => {
    const run = await createPaidRun()
    stubFal({ recorded: true })
    mockUploadExecutionFile.mockResolvedValue({
      id: 'file-1',
      name: 'video.mp4',
      size: 5,
      type: 'video/mp4',
      key: 'execution/video.mp4',
      url: '/api/files/serve/video.mp4',
    })

    const result = await runTool('video_falai', run)

    expect(result.error).toBeUndefined()
    expect(result.output.cost).toMatchObject({ total: FAL_CHARGE_DOLLARS * 1.5 })
    expect(await ledgerRows(run)).toHaveLength(0)
  })

  it("bills nothing for a job on the customer's own key", async () => {
    const run = await createPaidRun()
    stubFal({ recorded: true })

    const result = await runTool('video_falai', run, { apiKey: 'customer-key' })

    expect(result.error).toContain('Failed to store video')
    expect(await ledgerRows(run)).toHaveLength(0)
  })

  it("leaves a Chat job to Chat's own reconciliation", async () => {
    const run = await createPaidRun()
    stubFal({ recorded: true })
    const reconciliations: string[] = []

    await observeServiceCosts(
      async () => {},
      () => runTool('video_falai', run, {}, { copilotToolExecution: true }),
      async (error) => {
        reconciliations.push(error)
      }
    )

    expect(reconciliations).toEqual([expect.stringContaining('Undelivered fal video')])
    expect(await ledgerRows(run)).toHaveLength(0)
  })
})
