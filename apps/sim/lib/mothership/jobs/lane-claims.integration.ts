/** The job lane's claims, dispatch, process deaths, time limits, and usage retries. */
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
import { copilotRuns, jobExecutionLogs, workflowSchedule } from '@sim/db/schema'
import { generateId } from '@sim/utils/id'
import { eq, inArray, sql } from 'drizzle-orm'
import { checkAttributedUsageLimits } from '@/lib/billing/core/attribution'
import { acquireLock, getRedisClient, releaseLock } from '@/lib/core/config/redis'
import { ABANDONED_RUN_CURSOR_KEY } from '@/lib/mothership/async-runs/orphaned-runs'
import { claimDueJobOccurrences } from '@/lib/mothership/jobs/claim'
import { dispatchJobOccurrence } from '@/lib/mothership/jobs/dispatch'
import { finalizeJobRun } from '@/lib/mothership/jobs/finalize'
import { jobLaneWorkQuery, runJobLane } from '@/lib/mothership/jobs/lane'
import {
  dueAgain,
  legsFor,
  payer,
  reconcileUntilSettled,
  registerJobLaneHooks,
  runsOf,
  schedule,
  seedJob,
  usageOutage,
  userId,
  waitFor,
  waitForChatRelease,
  workspaceId,
} from '@/lib/mothership/jobs/lane.test-helpers'
import { MIN_JOB_CADENCE_MS } from '@/lib/mothership/jobs/occurrence'
import { JOB_DISPATCH_GRACE_MS, reconcileJobRuns } from '@/lib/mothership/jobs/reconcile'
import { takeOverAbandonedRuns } from '@/lib/mothership/request/application/abandoned-runs'
import { startUnattendedTurn } from '@/lib/mothership/request/lifecycle/unattended'
import { readEvents } from '@/lib/mothership/request/session/buffer'
import {
  chatStreamLockKey,
  StreamControllerSupersededError,
} from '@/lib/mothership/request/session/controller-lease'
import { notifyScheduleAutoDisabled } from '@/lib/workflows/schedules/disable-notifications'

interface QueryPlan {
  'Node Type': string
  'Index Name'?: string
  'Shared Hit Blocks': number
  'Shared Read Blocks': number
  Plans?: QueryPlan[]
}

function planNodes(plan: QueryPlan): QueryPlan[] {
  return [plan, ...(plan.Plans ?? []).flatMap(planNodes)]
}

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

  it('does nothing but one indexed probe on a tick with no live jobs', async () => {
    /** What the archive migration leaves behind: retired jobs and their finished run logs. */
    const archivedIds = Array.from({ length: 2_000 }, () => generateId())
    await db.insert(workflowSchedule).values(
      archivedIds.map((id) => ({
        id,
        triggerType: 'schedule',
        sourceType: 'job',
        status: 'disabled',
        archivedAt: new Date(),
        nextRunAt: new Date(Date.now() - 60_000),
        sourceUserId: userId,
        sourceWorkspaceId: workspaceId,
      }))
    )
    await db.insert(jobExecutionLogs).values(
      Array.from({ length: 5_000 }, () => {
        const id = generateId()
        return {
          id,
          executionId: id,
          workspaceId,
          level: 'info',
          status: 'completed',
          trigger: 'mothership',
          startedAt: new Date(Date.now() - 60_000),
        }
      })
    )
    await db.execute(sql`ANALYZE workflow_schedule, job_execution_logs`)
    const now = new Date()
    vi.mocked(claimDueJobOccurrences).mockClear()
    vi.mocked(reconcileJobRuns).mockClear()

    try {
      expect(await runJobLane(now)).toEqual({ claimed: 0 })
      expect(claimDueJobOccurrences).not.toHaveBeenCalled()
      expect(reconcileJobRuns).not.toHaveBeenCalled()

      const plans = await db.execute<{ 'QUERY PLAN': { Plan: QueryPlan }[] }>(
        sql`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${jobLaneWorkQuery(now)}`
      )
      const plan = plans[0]['QUERY PLAN'][0].Plan
      const nodes = planNodes(plan)
      expect(nodes.some((node) => node['Node Type'] === 'Seq Scan')).toBe(false)
      expect(nodes.map((node) => node['Index Name']).filter(Boolean)).toEqual(
        expect.arrayContaining(['workflow_schedule_due_job_idx', 'job_execution_logs_open_idx'])
      )
      expect(plan['Shared Hit Blocks'] + plan['Shared Read Blocks']).toBeLessThan(20)
    } finally {
      await db.delete(jobExecutionLogs).where(eq(jobExecutionLogs.workspaceId, workspaceId))
      await db.delete(workflowSchedule).where(inArray(workflowSchedule.id, archivedIds))
    }
  })

  it('records an occurrence once when two ticks claim it at the same time, and starts it once', async () => {
    const { scheduleId, occurrenceId, dueAt } = await seedJob()
    const now = new Date()

    const [first, second] = await Promise.all([
      claimDueJobOccurrences(now, 10),
      claimDueJobOccurrences(now, 10),
    ])
    const claims = [...first, ...second].filter((claim) => claim.scheduleId === scheduleId)
    expect(claims).toEqual([{ executionId: occurrenceId, scheduleId, occurrenceAt: dueAt }])
    expect(await runsOf(scheduleId)).toHaveLength(1)
    expect(await schedule(scheduleId)).toMatchObject({ status: 'active', runCount: 1 })
    /** The next occurrence is the cron's next hour, never sooner than the minimum cadence. */
    const { nextRunAt } = await schedule(scheduleId)
    expect(nextRunAt?.getTime()).toBeGreaterThanOrEqual(dueAt.getTime() + MIN_JOB_CADENCE_MS)

    const outcomes = await Promise.all([
      dispatchJobOccurrence(occurrenceId),
      dispatchJobOccurrence(occurrenceId),
    ])
    expect(outcomes.filter((outcome) => outcome === 'started')).toHaveLength(1)
    await reconcileUntilSettled(occurrenceId)
    expect(legsFor(occurrenceId)).toHaveLength(1)
    expect(await runsOf(scheduleId)).toEqual([
      expect.objectContaining({
        status: 'complete',
        outcome: 'not_met',
        summary: 'Nothing to do.',
      }),
    ])
  })

  it('dispatches an occurrence whose claim committed but whose dispatch was lost, once', async () => {
    const { scheduleId, occurrenceId } = await seedJob()
    await claimDueJobOccurrences(new Date(), 10)

    /** Within the grace the dispatch may still be in flight elsewhere: nothing happens. */
    await reconcileJobRuns(new Date())
    expect(legsFor(occurrenceId)).toHaveLength(0)

    const later = new Date(Date.now() + JOB_DISPATCH_GRACE_MS + 1_000)
    await Promise.all([reconcileJobRuns(later), reconcileJobRuns(later)])
    await reconcileUntilSettled(occurrenceId)
    await reconcileJobRuns(later)

    expect(legsFor(occurrenceId)).toHaveLength(1)
    expect(await dispatchJobOccurrence(occurrenceId)).toBe('not_queued')
    const [chatRun] = await db
      .select({ chatId: copilotRuns.chatId })
      .from(copilotRuns)
      .where(eq(copilotRuns.streamId, occurrenceId))
    expect(
      await startUnattendedTurn({
        userId,
        workspaceId,
        chatId: chatRun.chatId,
        messageId: occurrenceId,
        message: 'again',
        origin: 'job',
        billingAttribution: await payer(),
        secretAuthority: {
          secretMountPolicy: { secretScope: 'selected', mountedSecrets: [] },
          secretActorUserId: userId,
          userIsActing: true,
        },
      })
    ).toBe('duplicate')
    expect(await runsOf(scheduleId)).toHaveLength(1)
  })

  it('finishes an occurrence whose Sim process died mid-run, finalizing it exactly once', async () => {
    const { chatId, scheduleId, occurrenceId } = await seedJob()
    worker.legs.set(occurrenceId, [
      { text: 'Started triage. ', mode: 'hang' },
      { text: 'Finished triage.', mode: 'end' },
    ])
    await runJobLane(new Date())
    await waitFor(async () => worker.open.has(occurrenceId), 'the first leg')
    /** The worker has written the text, but the process must persist it before it dies. */
    await waitFor(
      async () =>
        (await readEvents(occurrenceId, '0')).some(
          (event) => event.type === 'text' && event.payload.text === 'Started triage. '
        ),
      'the first leg text to persist before the process dies'
    )

    controllers.get(occurrenceId)?.abort(new StreamControllerSupersededError())
    worker.open.get(occurrenceId)?.response.socket?.destroy()
    worker.open.delete(occurrenceId)
    await waitFor(
      async () => !(await getRedisClient().get(chatStreamLockKey(chatId))),
      'the lock to lapse'
    )
    /** Before the takeover the turn is unfinished, so the occurrence stays running. */
    expect(await finalizeJobRun(occurrenceId)).toBe(false)
    await db
      .update(copilotRuns)
      .set({ updatedAt: sql`now() - interval '2 minutes'` })
      .where(eq(copilotRuns.streamId, occurrenceId))
    await waitFor(async () => {
      await getRedisClient().del(ABANDONED_RUN_CURSOR_KEY)
      await takeOverAbandonedRuns()
      return legsFor(occurrenceId).length === 2
    }, 'the takeover')
    await waitFor(async () => {
      const [run] = await db
        .select({ status: copilotRuns.status })
        .from(copilotRuns)
        .where(eq(copilotRuns.streamId, occurrenceId))
      return run?.status === 'complete'
    }, 'the turn to complete')

    const settled = await Promise.all([
      finalizeJobRun(occurrenceId),
      finalizeJobRun(occurrenceId),
      finalizeJobRun(occurrenceId),
    ])
    expect(settled.filter(Boolean)).toHaveLength(1)
    expect(await runsOf(scheduleId)).toEqual([
      expect.objectContaining({
        status: 'complete',
        outcome: 'not_met',
        summary: 'Started triage. Finished triage.',
      }),
    ])
    expect(await schedule(scheduleId)).toMatchObject({ failedCount: 0, status: 'active' })
  }, 60_000)

  it('stops a run at its time limit as a person pressing Stop would, ending it interrupted', async () => {
    const { scheduleId, occurrenceId } = await seedJob()
    worker.legs.set(occurrenceId, [{ text: 'Still triaging. ', mode: 'hang' }])
    await runJobLane(new Date())
    await waitFor(async () => worker.open.has(occurrenceId), 'the first leg')

    await reconcileJobRuns(new Date(Date.now() + 6 * 60 * 60_000 + 60_000))
    await reconcileUntilSettled(occurrenceId)

    expect(
      worker.requests.filter(
        (request) =>
          request.path === '/api/streams/explicit-abort' && request.body.messageId === occurrenceId
      )
    ).toHaveLength(1)
    expect(await runsOf(scheduleId)).toEqual([
      expect.objectContaining({
        status: 'complete',
        outcome: 'interrupted',
        summary: 'Stopped at the run time limit.',
      }),
    ])
    worker.open.get(occurrenceId)?.response.end()
    worker.open.delete(occurrenceId)
  }, 60_000)

  it('delivers a time-limit Stop an earlier pass recorded but died delivering, before finalizing', async () => {
    const { scheduleId, occurrenceId } = await seedJob()
    worker.legs.set(occurrenceId, [{ text: 'Still triaging. ', mode: 'hang' }])
    await runJobLane(new Date())
    await waitFor(async () => worker.open.has(occurrenceId), 'the first leg')
    /** What a pass leaves when it dies after recording why the run stops, before delivering it. */
    await db
      .update(jobExecutionLogs)
      .set({ executionData: sql`jsonb_build_object('deadlineStopRequestedAt', now())` })
      .where(eq(jobExecutionLogs.executionId, occurrenceId))

    await reconcileUntilSettled(occurrenceId)

    expect(
      worker.requests.filter(
        (request) =>
          request.path === '/api/streams/explicit-abort' && request.body.messageId === occurrenceId
      )
    ).toHaveLength(1)
    expect(await runsOf(scheduleId)).toEqual([
      expect.objectContaining({
        outcome: 'interrupted',
        summary: 'Stopped at the run time limit.',
      }),
    ])
    worker.open.get(occurrenceId)?.response.end()
    worker.open.delete(occurrenceId)
  }, 60_000)

  it('does not report a job a person turned off as turned off by its failures', async () => {
    vi.mocked(notifyScheduleAutoDisabled).mockClear()
    const { scheduleId, occurrenceId } = await seedJob()
    worker.legs.set(occurrenceId, [{ text: 'Still triaging. ', mode: 'hang' }])
    await runJobLane(new Date())
    await waitFor(async () => worker.open.has(occurrenceId), 'the first leg')
    /** Off by hand with two failures behind it, while this run is still live. */
    await db
      .update(workflowSchedule)
      .set({ status: 'disabled', failedCount: 2 })
      .where(eq(workflowSchedule.id, scheduleId))

    await reconcileJobRuns(new Date(Date.now() + 6 * 60 * 60_000 + 60_000))
    await reconcileUntilSettled(occurrenceId)

    expect(await schedule(scheduleId)).toMatchObject({ status: 'disabled', failedCount: 3 })
    expect(notifyScheduleAutoDisabled).not.toHaveBeenCalled()
    worker.open.get(occurrenceId)?.response.end()
    worker.open.delete(occurrenceId)
  }, 60_000)

  it('briefs a retried occurrence with its own run number, not the job count a later claim moved', async () => {
    const { chatId, scheduleId, occurrenceId } = await seedJob()
    await claimDueJobOccurrences(new Date(), 10)
    const later = await dueAgain(scheduleId)
    await claimDueJobOccurrences(new Date(), 10)
    expect(await schedule(scheduleId)).toMatchObject({ runCount: 2 })

    for (const id of [occurrenceId, later]) {
      await dispatchJobOccurrence(id)
      await reconcileUntilSettled(id)
      await waitForChatRelease(chatId, id)
    }

    expect(legsFor(occurrenceId)[0]?.body.message).toContain('(Run 1, scheduled for')
    expect(legsFor(later)[0]?.body.message).toContain('(Run 2, scheduled for')
  })

  it('leaves an occurrence another attempt is dispatching to that attempt', async () => {
    const { scheduleId, occurrenceId } = await seedJob()
    await claimDueJobOccurrences(new Date(), 10)
    const lock = `mothership:job-dispatch:${occurrenceId}`
    expect(await acquireLock(lock, 'another-attempt', 60)).toBe(true)
    try {
      expect(await dispatchJobOccurrence(occurrenceId)).toBe('already_started')
      expect(legsFor(occurrenceId)).toHaveLength(0)
      expect(await runsOf(scheduleId)).toEqual([expect.objectContaining({ status: 'queued' })])
    } finally {
      await releaseLock(lock, 'another-attempt')
    }
    expect(await dispatchJobOccurrence(occurrenceId)).toBe('started')
    await reconcileUntilSettled(occurrenceId)
  })

  it('retries an occurrence whose usage could not be read, and runs it once usage reads again', async () => {
    setEnvFlags({ isHosted: true })
    const { scheduleId, occurrenceId } = await seedJob()
    vi.mocked(checkAttributedUsageLimits).mockResolvedValueOnce(usageOutage)
    await runJobLane(new Date())
    expect(await runsOf(scheduleId)).toEqual([
      expect.objectContaining({ status: 'queued', outcome: null, dispatchFailures: 1 }),
    ])

    vi.mocked(checkAttributedUsageLimits).mockResolvedValueOnce({ isExceeded: false })
    await reconcileJobRuns(new Date(Date.now() + JOB_DISPATCH_GRACE_MS + 1_000))
    await reconcileUntilSettled(occurrenceId)
    expect(legsFor(occurrenceId)).toHaveLength(1)
    expect(await runsOf(scheduleId)).toEqual([
      expect.objectContaining({ status: 'complete', outcome: 'not_met', dispatchFailures: 1 }),
    ])
  })
})
