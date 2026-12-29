import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { gunzipSync } from 'node:zlib'
import { db, runOutsideTransactionContext } from '@sim/db'
import {
  asyncJobs,
  auditLog,
  dataDrainRuns,
  dataDrains,
  member,
  organization,
  outboxEvent,
  user,
} from '@sim/db/schema'
import { createSessionPrincipal } from '@sim/testing/factories/principal.factory'
import { createDeferred } from '@sim/testing/helpers/deferred'
import {
  billingSubscriptionMock,
  billingSubscriptionMockFns,
} from '@sim/testing/mocks/billing-subscription.mock'
import { envFlagsMock, resetEnvFlagsMock, setEnvFlags } from '@sim/testing/mocks/env-flags.mock'
import { sleep } from '@sim/utils/helpers'
import { generateId } from '@sim/utils/id'
import { and, eq, inArray, sql } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const { mockGetDestination } = vi.hoisted(() => ({ mockGetDestination: vi.fn() }))
vi.mock('@/ee/data-drains/lib/destinations/registry', () => ({
  getDestination: mockGetDestination,
}))
vi.mock('@/lib/billing/core/subscription', () => billingSubscriptionMock)
vi.mock('@/lib/core/config/env-flags', () => envFlagsMock)

import { getJobQueue } from '@/lib/core/async-jobs'
import { AsyncJobEnqueueError } from '@/lib/core/async-jobs/types'
import { testDataDrain, updateDataDrain } from '@/ee/data-drains/application/drains'
import { datadogDestination } from '@/ee/data-drains/lib/destinations/datadog'
import { dispatchDueDrains } from '@/ee/data-drains/lib/dispatcher'
import { decryptCredentials, encryptCredentials } from '@/ee/data-drains/lib/encryption'
import { enqueueDrain } from '@/ee/data-drains/lib/enqueue'
import { runDrain } from '@/ee/data-drains/lib/service'

const ids = { user: generateId(), organization: generateId() }
const checks: Array<{ name: string; status: string; durationMs: number }> = []
let drainId = ''
let fixtureDrainIds: string[] = []
let extraOrganizationIds: string[] = []
let testStartedAt = 0
let received: Array<Array<{ id: string }>> = []

async function seedRows(count: number, description?: string) {
  const createdAt = new Date(Date.now() - 10 * 60_000)
  await db.insert(auditLog).values(
    Array.from({ length: count }, (_, index) => ({
      id: `${drainId}-${index.toString().padStart(6, '0')}`,
      action: 'fixture.updated',
      resourceType: 'fixture',
      organizationId: ids.organization,
      metadata: { organizationId: ids.organization },
      description,
      createdAt,
    }))
  )
}

async function drainRow() {
  const [row] = await db.select().from(dataDrains).where(eq(dataDrains.id, drainId))
  if (!row) throw new Error('Drain fixture disappeared')
  return row
}

function destination(deliver?: (rows: Array<{ id: string }>) => Promise<void>, close?: () => void) {
  return {
    configSchema: { parse: (value: unknown) => value },
    credentialsSchema: { parse: (value: unknown) => value },
    openSession: () => ({
      async deliver({ body }: { body: Buffer }) {
        const rows = body
          .toString('utf8')
          .trim()
          .split('\n')
          .map((line) => JSON.parse(line))
        await deliver?.(rows)
        received.push(rows)
        return { locator: `fixture://${drainId}/${received.length}` }
      },
      async close() {
        close?.()
      },
    }),
  }
}

beforeAll(async () => {
  await db.insert(user).values({
    id: ids.user,
    name: 'Drain integrity fixture',
    email: `${ids.user}@drain.test`,
    emailVerified: true,
    createdAt: new Date(),
    updatedAt: new Date(),
  })
  await db.insert(organization).values({
    id: ids.organization,
    name: 'Drain integrity fixture',
    slug: ids.organization,
    createdAt: new Date(),
  })
  await db.insert(member).values({
    id: generateId(),
    organizationId: ids.organization,
    userId: ids.user,
    role: 'admin',
    createdAt: new Date(),
  })
})

beforeEach(async () => {
  testStartedAt = Date.now()
  drainId = generateId()
  fixtureDrainIds = [drainId]
  extraOrganizationIds = []
  received = []
  resetEnvFlagsMock()
  setEnvFlags({ isDataDrainsEnabled: true })
  billingSubscriptionMockFns.mockIsOrganizationOnEnterprisePlan.mockResolvedValue(true)
  mockGetDestination.mockReturnValue(destination())
  await db.insert(dataDrains).values({
    id: drainId,
    organizationId: ids.organization,
    name: drainId,
    source: 'audit_logs',
    destinationType: 'webhook',
    destinationConfig: {},
    destinationCredentials: await encryptCredentials({}),
    scheduleCadence: 'hourly',
    enabled: true,
    createdBy: ids.user,
  })
})

afterEach(async (context) => {
  checks.push({
    name: context.task.name,
    status: context.task.result?.state ?? 'unknown',
    durationMs: Date.now() - testStartedAt,
  })
  await db.delete(dataDrains).where(inArray(dataDrains.id, fixtureDrainIds))
  await db
    .delete(auditLog)
    .where(
      inArray(sql`${auditLog.metadata}->>'organizationId'`, [
        ids.organization,
        ...extraOrganizationIds,
      ])
    )
  if (extraOrganizationIds.length > 0) {
    await db.delete(organization).where(inArray(organization.id, extraOrganizationIds))
  }
})

afterAll(async () => {
  await db.delete(organization).where(eq(organization.id, ids.organization))
  await db.delete(user).where(eq(user.id, ids.user))
  const reportPath =
    process.env.DATA_DRAINS_REPORT_PATH ?? 'test-results/data-drains-integration.json'
  await mkdir(path.dirname(reportPath), { recursive: true })
  await writeFile(reportPath, JSON.stringify({ checks }, null, 2))
})

describe('data drain durable delivery', () => {
  it.each([
    { requestIdsReturned: true, failSecond: true, condition: 'before a later request fails' },
    { requestIdsReturned: false, failSecond: false, condition: 'without provider request IDs' },
  ])(
    'retains each accepted Datadog request $condition',
    async ({ requestIdsReturned, failSecond }) => {
      await seedRows(6, 'x'.repeat(425_000))
      await db
        .update(dataDrains)
        .set({
          destinationType: 'datadog',
          destinationConfig: { site: 'us1' },
          destinationCredentials: await encryptCredentials({ apiKey: 'fixture-dd-key' }),
        })
        .where(eq(dataDrains.id, drainId))
      mockGetDestination.mockReturnValue(datadogDestination)
      const acceptedIds: string[] = []
      const requestIds: string[] = []
      let posts = 0
      vi.stubGlobal('fetch', async (_url: unknown, init?: RequestInit) => {
        posts++
        if (failSecond && posts === 2)
          return new Response('Rejected fixture request', { status: 403 })
        const body = init?.body
        if (typeof body !== 'string' && !(body instanceof Uint8Array))
          throw new Error('Missing Datadog body')
        const payload =
          new Headers(init?.headers).get('content-encoding') === 'gzip'
            ? gunzipSync(body).toString('utf8')
            : typeof body === 'string'
              ? body
              : Buffer.from(body).toString('utf8')
        const rows = JSON.parse(payload) as Array<{ id: string }>
        acceptedIds.push(...rows.map((row) => row.id))
        const requestId = `fixture-request-${posts}`
        requestIds.push(requestId)
        return new Response(null, {
          status: 202,
          headers: requestIdsReturned ? { 'dd-request-id': requestId } : {},
        })
      })
      try {
        if (failSecond) {
          await expect(runDrain(drainId, 'cron')).rejects.toThrow(/HTTP 403/)
          const checkpoint = (await drainRow()).cursor
          expect(checkpoint).not.toBeNull()
          expect(JSON.parse(checkpoint ?? '{}').id).toBe(acceptedIds.at(-1))
        }
        await runDrain(drainId, 'cron')
        expect(acceptedIds).toEqual(
          Array.from({ length: 6 }, (_, index) => `${drainId}-${index.toString().padStart(6, '0')}`)
        )
        const runs = await db.select().from(dataDrainRuns).where(eq(dataDrainRuns.drainId, drainId))
        const locators = runs.flatMap((run) => run.locators ?? [])
        expect(new Set(locators).size).toBe(requestIds.length)
        if (requestIdsReturned) {
          for (const id of requestIds)
            expect(locators.some((locator) => locator.endsWith(`@${id}`))).toBe(true)
        }
      } finally {
        vi.unstubAllGlobals()
      }
    }
  )

  it('fails closed when malformed JSON credentials expose only a private-key fragment', async () => {
    await seedRows(1)
    const fragment = 'malformed-private-key-fragment-028f'
    await db
      .update(dataDrains)
      .set({
        destinationCredentials: await encryptCredentials({
          serviceAccountJson: `{"private_key":"${fragment}...`,
        }),
      })
      .where(eq(dataDrains.id, drainId))
    mockGetDestination.mockReturnValue(
      destination(async () => {
        throw new Error(`Invalid JSON near '${fragment}'`)
      })
    )
    const failure = await runDrain(drainId, 'cron').catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(Error)
    if (!(failure instanceof Error)) throw new Error('Expected delivery failure')
    expect(failure.message).not.toContain(fragment)
    const [run] = await db.select().from(dataDrainRuns).where(eq(dataDrainRuns.drainId, drainId))
    expect(run.status).toBe('failed')
    expect(run.error).not.toContain(fragment)
  })

  it('redacts saved credential values from persisted run failures and propagated errors', async () => {
    await seedRows(1)
    const bearerToken = 'drain-fixture-bearer-6a81'
    const privateKey = 'drain-fixture-private-key-94d2'
    await db
      .update(dataDrains)
      .set({
        destinationCredentials: await encryptCredentials({
          bearerToken,
          serviceAccountJson: JSON.stringify({ private_key: privateKey }),
        }),
      })
      .where(eq(dataDrains.id, drainId))
    mockGetDestination.mockReturnValue(
      destination(async () => {
        throw new Error(`HTTP 403 rejected credentials ${bearerToken} and ${privateKey}`)
      })
    )
    const failure = await runDrain(drainId, 'cron').catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(Error)
    if (!(failure instanceof Error)) throw new Error('Expected delivery failure')
    expect(failure.message).toContain('HTTP 403')
    expect(failure.message).not.toContain(bearerToken)
    expect(failure.message).not.toContain(privateKey)
    const [run] = await db.select().from(dataDrainRuns).where(eq(dataDrainRuns.drainId, drainId))
    expect(run.status).toBe('failed')
    expect(run.error).toContain('HTTP 403')
    expect(run.error).not.toContain(bearerToken)
    expect(run.error).not.toContain(privateKey)
    expect(run.error?.length).toBeLessThanOrEqual(4000)
  })

  it('redacts connection-test credential echoes from its response and organization audit', async () => {
    const bearerToken = 'connection-fixture-bearer-517d'
    const privateKey = 'connection-fixture-private-key-b719'
    await db
      .update(dataDrains)
      .set({
        destinationCredentials: await encryptCredentials({
          bearerToken,
          serviceAccountJson: JSON.stringify({ private_key: privateKey }),
        }),
      })
      .where(eq(dataDrains.id, drainId))
    mockGetDestination.mockReturnValue({
      ...destination(),
      async test() {
        throw new Error(`HTTP 401 rejected credentials ${bearerToken} and ${privateKey}`)
      },
    })
    const result = await testDataDrain.execute({
      principal: createSessionPrincipal({ userId: ids.user }),
      input: { organizationId: ids.organization, drainId },
    })
    expect(result.ok).toBe(false)
    const audit = await vi.waitFor(async () => {
      const [entry] = await db
        .select()
        .from(auditLog)
        .where(and(eq(auditLog.resourceId, drainId), eq(auditLog.action, 'data_drain.tested')))
      expect(entry).toBeDefined()
      return entry
    })
    const persistedAndReturned = JSON.stringify({ result, metadata: audit.metadata })
    expect(persistedAndReturned).toContain('HTTP 401')
    expect(persistedAndReturned).not.toContain(bearerToken)
    expect(persistedAndReturned).not.toContain(privateKey)
  })

  describe('changing where saved credentials are sent', () => {
    const splunk = {
      type: 'splunk' as const,
      config: { url: 'https://splunk.customer.example:8088', index: 'main' },
      credentials: { token: 'saved-splunk-token' },
    }
    const webhook = {
      type: 'webhook' as const,
      config: { url: 'https://hooks.example.com/customer' },
      credentials: { signingSecret: 's'.repeat(32), bearerToken: 'saved-bearer' },
    }
    const s3 = {
      type: 's3' as const,
      config: {
        bucket: 'sim-logs',
        region: 'us-east-1',
        endpoint: 'https://s3.example.com/customer',
      },
      credentials: { accessKeyId: 'AKIAFIXTURE', secretAccessKey: 'saved-secret' },
    }

    async function save({
      type,
      config,
      credentials,
    }: typeof splunk | typeof elsewhere | typeof webhook | typeof s3) {
      const saved = {
        destinationType: type,
        destinationConfig: config,
        destinationCredentials: await encryptCredentials(credentials),
      }
      await db.update(dataDrains).set(saved).where(eq(dataDrains.id, drainId))
      return saved
    }

    function update(body: Parameters<typeof updateDataDrain.execute>[0]['input']['body']) {
      return updateDataDrain.execute({
        principal: createSessionPrincipal({ userId: ids.user }),
        input: { organizationId: ids.organization, drainId, body },
      })
    }

    beforeEach(async () => {
      const { getDestination } = await vi.importActual<
        typeof import('@/ee/data-drains/lib/destinations/registry')
      >('@/ee/data-drains/lib/destinations/registry')
      mockGetDestination.mockImplementation(getDestination)
    })

    it.each([
      { change: 'a Splunk host', drain: splunk, url: { url: 'https://collector.other.example' } },
      {
        change: 'a webhook path on a shared host',
        drain: webhook,
        url: { url: 'https://hooks.example.com/someone-else' },
      },
      {
        change: 'an S3 endpoint',
        drain: s3,
        url: { endpoint: 'https://s3.example.com/someone-else' },
      },
    ])('refuses $change without the credentials', async ({ drain, url }) => {
      const saved = await save(drain)
      await expect(
        update({ destinationConfig: { ...drain.config, ...url } })
      ).rejects.toMatchObject({ code: 'validation' })
      expect(await drainRow()).toMatchObject(saved)
    })

    it('keeps the credentials for settings that leave the address alone', async () => {
      const { destinationCredentials } = await save(splunk)
      const destinationConfig = {
        url: 'https://splunk.customer.example:8088/services/collector/event',
        index: 'security',
      }
      await update({ destinationConfig })
      expect(await drainRow()).toMatchObject({ destinationConfig, destinationCredentials })
    })

    it('rotates the credentials without the address', async () => {
      const { destinationConfig } = await save(splunk)
      await update({ destinationCredentials: { token: 'rotated-token' } })
      const row = await drainRow()
      expect(row.destinationConfig).toEqual(destinationConfig)
      expect(await decryptCredentials(row.destinationCredentials)).toEqual({
        token: 'rotated-token',
      })
    })

    it('moves the drain when the credentials come with the new address', async () => {
      await save(splunk)
      const destinationConfig = { url: 'https://splunk.new.example:8088' }
      await update({ destinationConfig, destinationCredentials: { token: 'new-token' } })
      const row = await drainRow()
      expect(row.destinationConfig).toEqual(destinationConfig)
      expect(await decryptCredentials(row.destinationCredentials)).toEqual({ token: 'new-token' })
    })

    const elsewhere = {
      ...splunk,
      config: { url: 'https://collector.other.example' },
      credentials: { token: 'other-token' },
    }
    it.each([
      {
        half: 'a new address with credentials saved meanwhile',
        before: elsewhere,
        meanwhile: splunk,
        body: { destinationConfig: { ...elsewhere.config, index: 'main' } },
      },
      {
        half: 'new credentials with an address saved meanwhile',
        before: splunk,
        meanwhile: elsewhere,
        body: { destinationCredentials: { token: 'rotated-token' } },
      },
    ])('refuses to pair $half', async ({ before, meanwhile, body }) => {
      await save(before)
      let racing: Promise<unknown> | undefined
      await db.transaction(async (tx) => {
        await tx
          .update(dataDrains)
          .set({
            destinationConfig: meanwhile.config,
            destinationCredentials: await encryptCredentials(meanwhile.credentials),
          })
          .where(eq(dataDrains.id, drainId))
        await runOutsideTransactionContext(async () => {
          racing = update(body).catch((error: unknown) => error)
          await vi.waitFor(
            async () => {
              const [{ waiting }] = await db.execute<{ waiting: number }>(
                sql`select count(*)::int as waiting from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`
              )
              expect(waiting).toBe(1)
            },
            { timeout: 5_000 }
          )
        })
      })
      expect(await racing).toMatchObject({ code: 'conflict' })
      const row = await drainRow()
      expect(row.destinationConfig).toEqual(meanwhile.config)
      expect(await decryptCredentials(row.destinationCredentials)).toEqual(meanwhile.credentials)
    })
  })

  it('admits one worker for the same drain while delivery is in flight', async () => {
    await seedRows(1)
    const entered = createDeferred<void>()
    const release = createDeferred<void>()
    let firstDelivery = true
    mockGetDestination.mockReturnValue(
      destination(async () => {
        if (!firstDelivery) return
        firstDelivery = false
        entered.resolve()
        await release.promise
      })
    )
    const first = runDrain(drainId, 'cron')
    await entered.promise
    try {
      const second = await runDrain(drainId, 'manual')
      expect(second.status).toBe('skipped')
      const runs = await db.select().from(dataDrainRuns).where(eq(dataDrainRuns.drainId, drainId))
      expect(runs).toHaveLength(1)
    } finally {
      release.resolve()
      await first
    }
    expect(received.flat()).toHaveLength(1)
  })

  it('fences a worker whose running history has been reaped', async () => {
    await seedRows(1)
    const entered = createDeferred<void>()
    const release = createDeferred<void>()
    mockGetDestination.mockReturnValue(
      destination(async () => {
        entered.resolve()
        await release.promise
      })
    )
    const pending = runDrain(drainId, 'cron')
    await entered.promise
    await db
      .update(dataDrainRuns)
      .set({ status: 'failed', error: 'reaped' })
      .where(and(eq(dataDrainRuns.drainId, drainId), eq(dataDrainRuns.status, 'running')))
    release.resolve()
    await expect(pending).rejects.toThrow(/lease/i)
    expect((await drainRow()).cursor).toBeNull()
    const [run] = await db.select().from(dataDrainRuns).where(eq(dataDrainRuns.drainId, drainId))
    expect(run.status).toBe('failed')
    expect(run.error).toBe('reaped')
  })

  it('keeps acknowledged progress when a later delivery fails', async () => {
    await seedRows(1001)
    let attempts = 0
    mockGetDestination.mockReturnValue(
      destination(async () => {
        if (++attempts === 2) throw new Error('destination unavailable')
      })
    )
    await expect(runDrain(drainId, 'cron')).rejects.toThrow('destination unavailable')
    const confirmedRows = received.flat()
    const confirmedLast = confirmedRows[confirmedRows.length - 1]
    expect(confirmedRows.length).toBeGreaterThan(0)
    expect(JSON.parse((await drainRow()).cursor ?? '{}').id).toBe(confirmedLast.id)
    const [run] = await db.select().from(dataDrainRuns).where(eq(dataDrainRuns.drainId, drainId))
    expect(run.status).toBe('failed')
    expect(run.rowsExported).toBe(confirmedRows.length)
    expect(run.cursorAfter).toBe((await drainRow()).cursor)
  })

  it('stops a backlog at a bounded window and resumes without losing rows', async () => {
    await seedRows(10001)
    const first = await runDrain(drainId, 'cron')
    expect(first.rowsExported).toBeGreaterThan(0)
    expect(first.rowsExported).toBeLessThanOrEqual(10000)
    expect(first.locators.length).toBeLessThanOrEqual(100)
    for (let attempts = 0; attempts < 10 && received.flat().length < 10001; attempts++) {
      await runDrain(drainId, 'cron')
    }
    const deliveredIds = received.flat().map((row) => row.id)
    expect(deliveredIds).toHaveLength(10001)
    expect(new Set(deliveredIds).size).toBe(10001)
  }, 30_000)

  it('delivers an oversized record reduced and carries on with the rows after it', async () => {
    await seedRows(3)
    const oversizedId = `${drainId}-000001`
    await db
      .update(auditLog)
      .set({ description: 'x'.repeat(1024 * 1024 + 1) })
      .where(eq(auditLog.id, oversizedId))
    await runDrain(drainId, 'cron')
    const rows = received.flat()
    expect(rows.map((row) => row.id)).toEqual([
      `${drainId}-000000`,
      oversizedId,
      `${drainId}-000002`,
    ])
    expect(rows[1]).toMatchObject({
      action: 'fixture.updated',
      organizationId: ids.organization,
      truncatedFields: ['description'],
    })
    expect(rows[1]).not.toHaveProperty('description')
    expect(rows[0]).not.toHaveProperty('truncatedFields')
  })

  it('announces a failing drain once per streak and records its recovery', async () => {
    const announced = async () => {
      const entries = await db
        .select({ action: auditLog.action })
        .from(auditLog)
        .where(
          and(
            eq(auditLog.resourceId, drainId),
            inArray(auditLog.action, ['data_drain.failed', 'data_drain.recovered'])
          )
        )
        .orderBy(auditLog.createdAt)
      const notices = await db
        .select({ id: outboxEvent.id })
        .from(outboxEvent)
        .where(sql`${outboxEvent.payload}->>'drainId' = ${drainId}`)
      return { actions: entries.map((entry) => entry.action), notices: notices.length }
    }
    const runs = async (count: number, fails: boolean) => {
      mockGetDestination.mockReturnValue(
        destination(async () => {
          if (fails) throw new Error('destination unavailable')
        })
      )
      for (let run = 0; run < count; run++) await runDrain(drainId, 'cron').catch(() => undefined)
    }
    try {
      await seedRows(1)
      await runs(2, true)
      expect(await announced()).toEqual({ actions: [], notices: 0 })
      await runs(3, true)
      expect(await announced()).toEqual({ actions: ['data_drain.failed'], notices: 1 })
      await runs(2, false)
      expect(await announced()).toEqual({
        actions: ['data_drain.failed', 'data_drain.recovered'],
        notices: 1,
      })
    } finally {
      await db.delete(outboxEvent).where(sql`${outboxEvent.payload}->>'drainId' = ${drainId}`)
    }
  })

  it('executes a dispatched drain through the database queue fallback', async () => {
    await seedRows(1)
    await dispatchDueDrains()
    await vi.waitFor(
      async () => {
        expect((await drainRow()).cursor).not.toBeNull()
        const [run] = await db
          .select()
          .from(dataDrainRuns)
          .where(eq(dataDrainRuns.drainId, drainId))
        expect(run.status).toBe('success')
      },
      { timeout: 3000 }
    )
    expect(received.flat()).toHaveLength(1)
  })

  it('marks the queued job failed when destination delivery fails', async () => {
    await seedRows(1)
    mockGetDestination.mockReturnValue(
      destination(async () => {
        throw new Error('destination unavailable')
      })
    )
    const jobId = await enqueueDrain(drainId, 'cron')
    await vi.waitFor(async () => {
      const [job] = await db.select().from(asyncJobs).where(eq(asyncJobs.id, jobId))
      expect(job.status).toBe('failed')
      expect(job.error).toContain('destination unavailable')
      const [run] = await db.select().from(dataDrainRuns).where(eq(dataDrainRuns.drainId, drainId))
      expect(run.status).toBe('failed')
    })
    expect((await drainRow()).cursor).toBeNull()
    expect(received).toHaveLength(0)
  })

  it.each([
    { cadence: 'every_15_minutes', ageMs: 8 * 60_000, due: false },
    { cadence: 'every_15_minutes', ageMs: 8 * 60_000 + 1000, due: true },
    { cadence: 'hourly', ageMs: 55 * 60_000, due: false },
    { cadence: 'hourly', ageMs: 55 * 60_000 + 1000, due: true },
    { cadence: 'daily', ageMs: (23 * 60 + 55) * 60_000, due: false },
    { cadence: 'daily', ageMs: (23 * 60 + 55) * 60_000 + 1000, due: true },
  ] as const)(
    'dispatches a $cadence drain last claimed $ageMs ms ago only when due ($due)',
    async ({ cadence, ageMs, due }) => {
      const now = new Date()
      await db
        .update(dataDrains)
        .set({ scheduleCadence: cadence, lastRunAt: new Date(now.getTime() - ageMs) })
        .where(eq(dataDrains.id, drainId))
      const { dispatched } = await dispatchDueDrains(now)
      expect(dispatched).toBe(due ? 1 : 0)
      if (due) {
        await vi.waitFor(async () => {
          const [run] = await db
            .select()
            .from(dataDrainRuns)
            .where(eq(dataDrainRuns.drainId, drainId))
          expect(run.status).toBe('success')
        })
      }
    }
  )

  it('claims a 15-minute drain on the next tick when its run started minutes late', async () => {
    const claimedAt = new Date(Date.now() - 5 * 60_000)
    await db
      .update(dataDrains)
      .set({ scheduleCadence: 'every_15_minutes' })
      .where(eq(dataDrains.id, drainId))
    expect((await dispatchDueDrains(claimedAt)).dispatched).toBe(1)
    await vi.waitFor(async () => {
      const [run] = await db.select().from(dataDrainRuns).where(eq(dataDrainRuns.drainId, drainId))
      expect(run.status).toBe('success')
    })
    const nextTick = new Date(claimedAt.getTime() + 15 * 60_000)
    expect((await dispatchDueDrains(nextTick)).dispatched).toBe(1)
    await vi.waitFor(async () => {
      const runs = await db.select().from(dataDrainRuns).where(eq(dataDrainRuns.drainId, drainId))
      expect(runs.map((run) => run.status)).toEqual(['success', 'success'])
    })
  })

  it('claims a due drain once when dispatchers race', async () => {
    await seedRows(1)
    const now = new Date()
    const dispatches = await Promise.all([dispatchDueDrains(now), dispatchDueDrains(now)])
    expect(dispatches.reduce((total, dispatch) => total + dispatch.dispatched, 0)).toBe(1)
    await vi.waitFor(async () => {
      const [run] = await db.select().from(dataDrainRuns).where(eq(dataDrainRuns.drainId, drainId))
      expect(run.status).toBe('success')
    })
    expect(received.flat()).toHaveLength(1)
  })

  it('bounds the database fallback to two active drains across organizations', async () => {
    await seedRows(1)
    const original = await drainRow()
    const extraIds = [generateId(), generateId()]
    extraOrganizationIds = [generateId(), generateId()]
    fixtureDrainIds.push(...extraIds)
    await db.insert(organization).values(
      extraOrganizationIds.map((id) => ({
        id,
        name: id,
        slug: id,
        createdAt: new Date(),
      }))
    )
    await db.insert(dataDrains).values(
      extraIds.map((id, index) => ({
        ...original,
        id,
        name: id,
        organizationId: extraOrganizationIds[index],
      }))
    )
    await db.insert(auditLog).values(
      extraOrganizationIds.map((organizationId) => ({
        id: generateId(),
        action: 'fixture.updated',
        resourceType: 'fixture',
        organizationId,
        metadata: { organizationId },
        createdAt: new Date(Date.now() - 10 * 60_000),
      }))
    )
    const firstTwoEntered = createDeferred<void>()
    const thirdEntered = createDeferred<void>()
    const release = createDeferred<void>()
    let active = 0
    let entered = 0
    let peakActive = 0
    mockGetDestination.mockReturnValue(
      destination(async () => {
        entered++
        active++
        peakActive = Math.max(peakActive, active)
        if (entered === 2) firstTwoEntered.resolve()
        if (entered === 3) thirdEntered.resolve()
        await release.promise
        active--
      })
    )
    const jobs = await Promise.all([
      enqueueDrain(drainId, 'cron'),
      enqueueDrain(extraIds[0], 'cron'),
    ])
    await firstTwoEntered.promise
    jobs.push(await enqueueDrain(extraIds[1], 'cron'))
    try {
      const observation = await Promise.race([
        thirdEntered.promise.then(() => 'entered'),
        sleep(300).then(() => 'queued'),
      ])
      expect(observation).toBe('queued')
      expect(peakActive).toBe(2)
    } finally {
      release.resolve()
      await vi.waitFor(async () => {
        const rows = await db.select().from(asyncJobs).where(inArray(asyncJobs.id, jobs))
        expect(rows).toHaveLength(3)
        expect(rows.every((row) => row.status === 'completed')).toBe(true)
      })
    }
    expect(received.flat()).toHaveLength(3)
  })

  it.each([
    { failContinuation: false, condition: 'without an enqueue failure' },
    { failContinuation: true, condition: 'after a transient continuation enqueue failure' },
  ])(
    'continues every bounded window $condition',
    async ({ failContinuation }) => {
      await seedRows(10001)
      const queue = await getJobQueue()
      const enqueue = queue.enqueue.bind(queue)
      let rejected = false
      const fault = vi
        .spyOn(queue, 'enqueue')
        .mockImplementation(async (type, payload, options) => {
          if (failContinuation && !rejected && received.flat().length === 10000) {
            rejected = true
            throw new AsyncJobEnqueueError('Transient fixture enqueue rejection', {
              acceptance: 'rejected',
              retryable: true,
            })
          }
          return enqueue(type, payload, options)
        })
      try {
        await dispatchDueDrains()
        await vi.waitFor(
          async () => {
            expect(received.flat()).toHaveLength(10001)
            const runs = await db
              .select()
              .from(dataDrainRuns)
              .where(eq(dataDrainRuns.drainId, drainId))
            expect(runs.length).toBeGreaterThan(1)
            expect(runs.every((run) => run.status === 'success')).toBe(true)
          },
          { timeout: 10_000 }
        )
        expect(new Set(received.flat().map((row) => row.id)).size).toBe(10001)
      } finally {
        fault.mockRestore()
      }
    },
    30_000
  )

  it('rechecks an organization entitlement before a queued worker reads or delivers its data', async () => {
    await seedRows(1)
    setEnvFlags({ isBillingEnabled: true })
    billingSubscriptionMockFns.mockIsOrganizationOnEnterprisePlan.mockResolvedValue(false)
    const result = await runDrain(drainId, 'cron')
    expect(result.status).toBe('skipped')
    expect(received).toHaveLength(0)
    expect((await drainRow()).cursor).toBeNull()
    expect(
      await db.select().from(dataDrainRuns).where(eq(dataDrainRuns.drainId, drainId))
    ).toHaveLength(0)
  })

  it('closes its session and keeps the acknowledged checkpoint when cancellation arrives after delivery', async () => {
    await seedRows(1)
    const controller = new AbortController()
    let closed = false
    mockGetDestination.mockReturnValue(
      destination(
        async () => controller.abort(),
        () => {
          closed = true
        }
      )
    )
    await expect(runDrain(drainId, 'cron', { signal: controller.signal })).rejects.toThrow(
      /cancelled|aborted/i
    )
    expect(closed).toBe(true)
    expect(received.flat()).toHaveLength(1)
    expect(JSON.parse((await drainRow()).cursor ?? '{}').id).toBe(received[0][0].id)
    const [run] = await db.select().from(dataDrainRuns).where(eq(dataDrainRuns.drainId, drainId))
    expect(run.status).toBe('failed')
  })

  it('preserves successful delivery when releasing the destination session fails', async () => {
    await seedRows(1)
    mockGetDestination.mockReturnValue(
      destination(undefined, () => {
        throw new Error('close failed')
      })
    )
    const result = await runDrain(drainId, 'cron')
    expect(result.status).toBe('success')
    expect(received.flat()).toHaveLength(1)
    expect((await drainRow()).cursor).toBe(result.cursorAfter)
  })
})
