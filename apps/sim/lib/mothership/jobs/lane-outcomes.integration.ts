/** How the job lane settles, skips, completes, and turns off occurrences and jobs. */
import { envFlagsMock, setEnvFlags } from '@sim/testing/mocks/env-flags.mock'
import { featureFlagsMock } from '@sim/testing/mocks/feature-flags.mock'
import { afterAll, describe, expect, it, vi } from 'vitest'

const { inheritedEnv, worker } = await vi.hoisted(async () => {
  const { createServer } = await import('node:http')
  type Leg = { text: string; mode: 'end' | 'hang' | 'fail' }
  const worker = {
    requests: [] as Array<{ path: string; body: Record<string, unknown> }>,
    /** The legs each stream's successive POSTs answer; a stream with none completes at once. */
    legs: new Map<string, Leg[]>(),
    open: new Map<string, { response: import('node:http').ServerResponse; offset: number }>(),
  }
  const frame = (streamId: string, chatId: unknown, seq: number, type: string, payload: unknown) =>
    `data: ${JSON.stringify({
      v: 1,
      type,
      seq,
      ts: new Date().toISOString(),
      stream: { streamId, chatId },
      payload,
    })}\n\n`
  const server = createServer(async (request, response) => {
    let raw = ''
    for await (const chunk of request) raw += chunk
    const body = raw ? JSON.parse(raw) : {}
    const path = request.url ?? ''
    worker.requests.push({ path, body })
    if (path === '/api/streams/explicit-abort') {
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ settled: true }))
      return
    }
    if (path !== '/api/mothership') {
      response.writeHead(404, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ error: 'Run not found' }))
      return
    }
    const streamId = String(body.messageId ?? '')
    const leg = worker.legs.get(streamId)?.shift() ?? { text: 'Nothing to do.', mode: 'end' }
    if (leg.mode === 'fail') {
      response.writeHead(500, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ error: 'internal' }))
      return
    }
    const offset = Number(body.receivedTextChars ?? 0)
    response.writeHead(200, { 'content-type': 'text/event-stream' })
    response.write(frame(streamId, body.chatId, 1, 'session', { kind: 'start' }))
    response.write(
      frame(streamId, body.chatId, 2, 'text', {
        channel: 'assistant',
        text: leg.text,
        textOffset: offset,
      })
    )
    const textLength = offset + leg.text.length
    if (leg.mode === 'end') {
      response.write(
        frame(streamId, body.chatId, 3, 'complete', { status: 'complete', textLength })
      )
      response.end('data: [DONE]\n\n')
      return
    }
    worker.open.set(streamId, { response, offset: textLength })
  })
  /** Ends a turn's open leg as complete, as the worker does when the agent finishes. */
  const finish = (streamId: string, chatId: string) => {
    const open = worker.open.get(streamId)
    if (!open) throw new Error('No open leg to finish')
    worker.open.delete(streamId)
    open.response.write(
      frame(streamId, chatId, 3, 'complete', { status: 'complete', textLength: open.offset })
    )
    open.response.end('data: [DONE]\n\n')
  }
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as { port: number }
  const inheritedEnv = {
    SIM_AGENT_API_URL: process.env.SIM_AGENT_API_URL,
    COPILOT_API_KEY: process.env.COPILOT_API_KEY,
  }
  process.env.COPILOT_API_KEY = 'job-lane-fixture-key'
  process.env.SIM_AGENT_API_URL = `http://127.0.0.1:${port}`
  return { inheritedEnv, worker: Object.assign(worker, { server, finish }) }
})

vi.mock('@/lib/core/config/env-flags', () => envFlagsMock)

/** Spied so the idle tick can prove it neither claims nor reconciles. */
vi.mock('@/lib/mothership/jobs/claim', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/mothership/jobs/claim')>()
  return { ...actual, claimDueJobOccurrences: vi.fn(actual.claimDueJobOccurrences) }
})
vi.mock('@/lib/mothership/jobs/reconcile', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/mothership/jobs/reconcile')>()
  return { ...actual, reconcileJobRuns: vi.fn(actual.reconcileJobRuns) }
})
vi.mock('@/lib/core/config/feature-flags', () => featureFlagsMock)
/** Spied so a test can answer the hosted usage gate without a billing ledger. */
vi.mock('@/lib/billing/core/attribution', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/billing/core/attribution')>()
  return { ...actual, checkAttributedUsageLimits: vi.fn(actual.checkAttributedUsageLimits) }
})
/** Spied so a test can tell an automatic turn-off, which emails the job's people, from none. */
vi.mock('@/lib/workflows/schedules/disable-notifications', () => ({
  notifyScheduleAutoDisabled: vi.fn(async () => {}),
}))

const { controllers } = vi.hoisted(() => ({ controllers: new Map<string, AbortController>() }))
vi.mock('@/lib/mothership/request/session/abort', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/mothership/request/session/abort')>()
  return {
    ...actual,
    registerActiveStream: (streamId: string, controller: AbortController) => {
      controllers.set(streamId, controller)
      actual.registerActiveStream(streamId, controller)
    },
  }
})

import { db } from '@sim/db'
import { copilotRuns, jobExecutionLogs, permissions, workflowSchedule } from '@sim/db/schema'
import { generateId } from '@sim/utils/id'
import { eq, sql } from 'drizzle-orm'
import { checkAttributedUsageLimits } from '@/lib/billing/core/attribution'
import { getRedisClient } from '@/lib/core/config/redis'
import { recordJobRunSpend } from '@/lib/mothership/jobs/budget'
import { claimDueJobOccurrences } from '@/lib/mothership/jobs/claim'
import { dispatchJobOccurrence } from '@/lib/mothership/jobs/dispatch'
import { runJobLane } from '@/lib/mothership/jobs/lane'
import {
  dueAgain,
  legsFor,
  reconcileUntilSettled,
  registerJobLaneHooks,
  runsOf,
  schedule,
  seedJob,
  usageOutage,
  userId,
  waitFor,
  waitForChatRelease,
} from '@/lib/mothership/jobs/lane.test-helpers'
import { reconcileJobRuns } from '@/lib/mothership/jobs/reconcile'
import {
  chatStreamLockKey,
  StreamControllerSupersededError,
} from '@/lib/mothership/request/session/controller-lease'
import { notifyScheduleAutoDisabled } from '@/lib/workflows/schedules/disable-notifications'

afterAll(async () => {
  /** A test that failed before ending its stream must not hold the server open. */
  worker.server.closeAllConnections()
  await new Promise<void>((resolve) => worker.server.close(() => resolve()))
  for (const [key, value] of Object.entries(inheritedEnv)) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
})

describe('the scheduled job lane', () => {
  registerJobLaneHooks(worker)

  it('ends an occurrence whose usage stays unreadable at its last attempt, and skips one whose billing is blocked', async () => {
    setEnvFlags({ isHosted: true })
    const outage = await seedJob()
    await claimDueJobOccurrences(new Date(), 10)
    for (let attempt = 1; attempt <= 5; attempt++) {
      vi.mocked(checkAttributedUsageLimits).mockResolvedValueOnce(usageOutage)
      expect(await dispatchJobOccurrence(outage.occurrenceId)).toBe(
        attempt < 5 ? 'retry' : 'failed'
      )
    }
    expect(await runsOf(outage.scheduleId)).toEqual([
      expect.objectContaining({ outcome: 'failed', summary: 'The run could not be started.' }),
    ])
    expect(legsFor(outage.occurrenceId)).toHaveLength(0)

    const blocked = await seedJob()
    await claimDueJobOccurrences(new Date(), 10)
    vi.mocked(checkAttributedUsageLimits).mockResolvedValueOnce({
      isExceeded: true,
      message: 'Billing is blocked for this account.',
      reason: 'billing_blocked',
    })
    expect(await dispatchJobOccurrence(blocked.occurrenceId)).toBe('skipped_budget')
    expect(await runsOf(blocked.scheduleId)).toEqual([
      expect.objectContaining({
        outcome: 'skipped_budget',
        summary: 'Billing is blocked for this account.',
      }),
    ])
  })

  it('runs a one-shot job once and completes it', async () => {
    const { scheduleId, occurrenceId } = await seedJob({ cronExpression: null })
    await runJobLane(new Date())
    await reconcileUntilSettled(occurrenceId)
    await runJobLane(new Date())

    expect(await schedule(scheduleId)).toMatchObject({
      status: 'completed',
      nextRunAt: null,
      runCount: 1,
    })
    expect(await runsOf(scheduleId)).toHaveLength(1)
    expect(legsFor(occurrenceId)).toHaveLength(1)
  })

  it('completes a job whose max_runs is spent without running it', async () => {
    const { scheduleId, occurrenceId } = await seedJob({ maxRuns: 2, runCount: 2 })
    await runJobLane(new Date())
    expect(await schedule(scheduleId)).toMatchObject({ status: 'completed', runCount: 2 })
    expect(await runsOf(scheduleId)).toEqual([])
    expect(legsFor(occurrenceId)).toHaveLength(0)
  })

  it('skips an occurrence while another turn holds the job chat', async () => {
    const { chatId, scheduleId, occurrenceId } = await seedJob()
    await getRedisClient().set(
      chatStreamLockKey(chatId),
      `${generateId()}\n${generateId()}`,
      'EX',
      60
    )
    try {
      await runJobLane(new Date())
    } finally {
      await getRedisClient().del(chatStreamLockKey(chatId))
    }
    expect(await runsOf(scheduleId)).toEqual([
      expect.objectContaining({ status: 'complete', outcome: 'skipped_busy' }),
    ])
    expect(legsFor(occurrenceId)).toHaveLength(0)
    expect(await schedule(scheduleId)).toMatchObject({ failedCount: 0, status: 'active' })
  })

  it('turns the job off, starting nothing, once its owner lost access', async () => {
    const { scheduleId, occurrenceId } = await seedJob()
    await db.delete(permissions).where(eq(permissions.userId, userId))
    await runJobLane(new Date())
    expect(await runsOf(scheduleId)).toEqual([
      expect.objectContaining({ status: 'complete', outcome: 'blocked' }),
    ])
    expect(await schedule(scheduleId)).toMatchObject({
      status: 'disabled',
      disabledReason: 'authorization_error',
    })
    expect(legsFor(occurrenceId)).toHaveLength(0)
  })

  it('turns off a job whose chat is gone as no longer valid, not as unauthorized', async () => {
    vi.mocked(notifyScheduleAutoDisabled).mockClear()
    const { scheduleId, occurrenceId } = await seedJob()
    await claimDueJobOccurrences(new Date(), 10)
    await db
      .update(workflowSchedule)
      .set({ sourceChatId: null })
      .where(eq(workflowSchedule.id, scheduleId))

    expect(await dispatchJobOccurrence(occurrenceId)).toBe('blocked')
    expect(await runsOf(scheduleId)).toEqual([
      expect.objectContaining({ outcome: 'blocked', summary: 'The job has no owner or chat.' }),
    ])
    expect(await schedule(scheduleId)).toMatchObject({
      status: 'disabled',
      disabledReason: 'invalid_schedule',
    })
    expect(notifyScheduleAutoDisabled).toHaveBeenCalledExactlyOnceWith({
      scheduleId,
      reason: 'invalid_schedule',
    })
    expect(legsFor(occurrenceId)).toHaveLength(0)
  })

  it('completes an until_complete job once a run reports its condition met', async () => {
    const { chatId, scheduleId, occurrenceId } = await seedJob({ lifecycle: 'until_complete' })
    worker.legs.set(occurrenceId, [{ text: 'The queue is empty.', mode: 'hang' }])
    await runJobLane(new Date())
    await waitFor(async () => worker.open.has(occurrenceId), 'the leg')
    /** What `jobs report --outcome met` records while the run is live. */
    await db
      .update(jobExecutionLogs)
      .set({ outcome: 'met', summary: 'Queue empty.' })
      .where(eq(jobExecutionLogs.executionId, occurrenceId))
    worker.finish(occurrenceId, chatId)
    await waitFor(async () => {
      const [run] = await db
        .select({ status: copilotRuns.status })
        .from(copilotRuns)
        .where(eq(copilotRuns.streamId, occurrenceId))
      return run?.status === 'complete'
    }, 'the turn to complete')
    /** The next occurrence comes due before any pass settled the met run. */
    await dueAgain(scheduleId)
    await runJobLane(new Date())

    expect(await runsOf(scheduleId)).toEqual([
      expect.objectContaining({ status: 'complete', outcome: 'met', summary: 'Queue empty.' }),
    ])
    expect(await schedule(scheduleId)).toMatchObject({ status: 'completed', nextRunAt: null })
  })

  it('gives a recovered run back the spend-cap link its dead process never wrote', async () => {
    const { chatId, scheduleId, occurrenceId } = await seedJob()
    worker.legs.set(occurrenceId, [{ text: 'Working.', mode: 'hang' }])
    await runJobLane(new Date())
    await waitFor(async () => worker.open.has(occurrenceId), 'the leg')
    const billingRequestId = generateId()
    /** Its admission was recorded on the run, then the process died before linking the record. */
    await db
      .update(copilotRuns)
      .set({
        requestContext: sql`jsonb_set(${copilotRuns.requestContext}, '{recovery,billingAdmission}', ${JSON.stringify({ billingRequestId, serializedAttribution: 'fixture' })}::jsonb)`,
      })
      .where(eq(copilotRuns.streamId, occurrenceId))
    await db
      .update(jobExecutionLogs)
      .set({ billingRequestId: null })
      .where(eq(jobExecutionLogs.executionId, occurrenceId))

    await reconcileJobRuns(new Date())

    const [record] = await db
      .select({ billingRequestId: jobExecutionLogs.billingRequestId })
      .from(jobExecutionLogs)
      .where(eq(jobExecutionLogs.scheduleId, scheduleId))
    expect(record?.billingRequestId).toBe(billingRequestId)
    worker.finish(occurrenceId, chatId)
    await reconcileUntilSettled(occurrenceId)
  })

  it('ends a running occurrence whose run was removed, instead of re-reading it forever', async () => {
    const { chatId, scheduleId, occurrenceId } = await seedJob()
    worker.legs.set(occurrenceId, [{ text: 'Working.', mode: 'hang' }])
    await runJobLane(new Date())
    await waitFor(async () => worker.open.has(occurrenceId), 'the leg')
    controllers.get(occurrenceId)?.abort(new StreamControllerSupersededError())
    worker.open.get(occurrenceId)?.response.socket?.destroy()
    worker.open.delete(occurrenceId)
    await waitFor(
      async () => !(await getRedisClient().get(chatStreamLockKey(chatId))),
      'the lock to lapse'
    )
    await db.delete(copilotRuns).where(eq(copilotRuns.streamId, occurrenceId))

    await reconcileJobRuns(new Date(Date.now() + 6 * 60 * 60_000 + 60_000))

    expect(await runsOf(scheduleId)).toEqual([
      expect.objectContaining({ status: 'complete', outcome: 'interrupted' }),
    ])
  }, 60_000)

  it('ends a queued occurrence whose job was deleted, so the lane goes idle', async () => {
    const { scheduleId, occurrenceId } = await seedJob()
    await claimDueJobOccurrences(new Date(), 10)
    await db.delete(workflowSchedule).where(eq(workflowSchedule.id, scheduleId))

    await reconcileJobRuns(new Date())

    const [record] = await db
      .select({ status: jobExecutionLogs.status, outcome: jobExecutionLogs.outcome })
      .from(jobExecutionLogs)
      .where(eq(jobExecutionLogs.executionId, occurrenceId))
    expect(record).toEqual({ status: 'complete', outcome: 'blocked' })
    await db.delete(jobExecutionLogs).where(eq(jobExecutionLogs.executionId, occurrenceId))
  })

  it('turns a job off after three failed runs in a row, and a verdict clears the streak', async () => {
    vi.mocked(notifyScheduleAutoDisabled).mockClear()
    const { chatId, scheduleId, occurrenceId } = await seedJob()
    const fail = (id: string) =>
      worker.legs.set(
        id,
        Array.from({ length: 6 }, () => ({ text: '', mode: 'fail' as const }))
      )
    fail(occurrenceId)
    await runJobLane(new Date())
    await reconcileUntilSettled(occurrenceId)
    await waitForChatRelease(chatId, occurrenceId)
    expect(await schedule(scheduleId)).toMatchObject({ failedCount: 1, status: 'active' })

    const recovered = await dueAgain(scheduleId)
    await runJobLane(new Date())
    await reconcileUntilSettled(recovered)
    await waitForChatRelease(chatId, recovered)
    expect(await schedule(scheduleId)).toMatchObject({ failedCount: 0, status: 'active' })

    for (let failure = 1; failure <= 3; failure++) {
      const id = await dueAgain(scheduleId)
      fail(id)
      await runJobLane(new Date())
      await reconcileUntilSettled(id)
      await waitForChatRelease(chatId, id)
      expect(await schedule(scheduleId)).toMatchObject({
        failedCount: failure,
        status: failure < 3 ? 'active' : 'disabled',
        disabledReason: failure < 3 ? null : 'consecutive_failures',
      })
    }
    const outcomes = (await runsOf(scheduleId)).map((run) => run.outcome).sort()
    expect(outcomes).toEqual(['failed', 'failed', 'failed', 'failed', 'not_met'])
    expect(notifyScheduleAutoDisabled).toHaveBeenCalledExactlyOnceWith({
      scheduleId,
      reason: 'consecutive_failures',
    })

    await dueAgain(scheduleId)
    await runJobLane(new Date())
    expect(await runsOf(scheduleId)).toHaveLength(5)
  }, 120_000)

  it('pauses a job run once its settled cost reaches the cap, across out-of-order callbacks', async () => {
    const { scheduleId, occurrenceId } = await seedJob()
    await claimDueJobOccurrences(new Date(), 10)
    const billingRequestId = generateId()
    await db
      .update(jobExecutionLogs)
      .set({ billingRequestId })
      .where(eq(jobExecutionLogs.executionId, occurrenceId))
    await db
      .update(workflowSchedule)
      .set({ runBudgetUsd: '1.5000' })
      .where(eq(workflowSchedule.id, scheduleId))

    expect(await recordJobRunSpend(billingRequestId, 0.9)).toBeNull()
    expect(await recordJobRunSpend(billingRequestId, 1.6)).toMatchObject({
      reason: 'job_run_budget',
      action: 'increase_limit',
    })
    /** A late, lower cumulative callback never lowers the recorded spend. */
    expect(await recordJobRunSpend(billingRequestId, 1.2)).toMatchObject({
      reason: 'job_run_budget',
    })
    const [row] = await db
      .select({ cost: jobExecutionLogs.cost })
      .from(jobExecutionLogs)
      .where(eq(jobExecutionLogs.executionId, occurrenceId))
    expect(row.cost).toEqual({ total: 1.6 })
    expect(await recordJobRunSpend(generateId(), 100)).toBeNull()
  })
})
