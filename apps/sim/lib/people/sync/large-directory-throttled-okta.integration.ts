/** Large directories: a throttled 10,000-account Okta resume, a disabled rollout, and a late page. */
import { db } from '@sim/db'
import { peopleDirectoryEntry as entry, peopleDirectorySync as sync } from '@sim/db/schema'
import { createDeferred } from '@sim/testing/helpers/deferred'
import { jsonResponse } from '@sim/testing/helpers/http'
import { inputValidationMock } from '@sim/testing/mocks/input-validation.mock'
import { count, eq } from 'drizzle-orm'
import { expect, it, vi } from 'vitest'
import * as flags from '@/lib/core/config/feature-flags'
import { configurePeopleSync } from '@/lib/people/application/directory-sync'
import { getChartBranch } from '@/lib/people/repository'
import {
  config,
  fetchPage,
  organizationId,
  ownerId,
  person,
  principal,
  publishBaseline,
  registerDirectoryFixture,
} from '@/lib/people/sync/large-directory.test-helpers'
import { runDirectorySync } from '@/lib/people/sync/runner'
import {
  configureDirectorySync,
  disconnectDirectorySync,
  getDirectorySync,
  requestDirectorySync,
} from '@/lib/people/sync/service'

vi.mock('@/lib/core/security/input-validation.server', () => inputValidationMock)
vi.hoisted(() => vi.stubEnv('PEOPLE', 'true'))

registerDirectoryFixture()

it('resumes a throttled directory beyond 10,000 accounts and publishes the complete tree once', async () => {
  const directorId = await publishBaseline()
  const size = 10241
  const slice = 200
  const throttleAt = 600
  const requested: number[] = []
  let throttled = false
  fetchPage.mockImplementation(async (url, options) => {
    expect(options.headers.Authorization).toBe(`SSWS ${config.token}`)
    const page = new URL(url)
    expect(page.origin).toBe('https://resume.okta.com')
    const offset = Number(page.searchParams.get('after') ?? 0)
    requested.push(offset)
    if (offset === throttleAt && !throttled) {
      throttled = true
      return jsonResponse(
        { message: config.token },
        { status: 429, headers: { 'Retry-After': '120' } }
      )
    }
    const limit = Math.min(slice, Number(page.searchParams.get('limit') || slice), size - offset)
    const records = Array.from({ length: limit }, (_, index) => {
      const n = offset + index
      return n === size - 1
        ? person('director', 'Director')
        : person(`employee-${n}`, 'Engineer', 'director')
    })
    if (offset + limit === size) return jsonResponse(records)
    page.searchParams.set('after', String(offset + limit))
    return jsonResponse(records, { headers: { Link: `<${page.href}>; rel="next"` } })
  })

  const started = Date.now()
  let status = await requestDirectorySync(organizationId)
  expect(status.state).toBe('failed')
  expect(status.retryBlocked).toBe(true)
  expect(status.progress).toEqual({ phase: 'users', usersRead: throttleAt })
  expect(Date.parse(status.retryAt ?? '')).toBeGreaterThanOrEqual(started + 119000)
  expect(JSON.stringify(status)).not.toContain(config.token)
  const beforeRetry = [...requested]
  await requestDirectorySync(organizationId)
  expect(await runDirectorySync(organizationId, 'cron')).toBe(false)
  expect(requested).toEqual(beforeRetry)

  const verifyBaseline = async () => {
    const [{ total }] = await db
      .select({ total: count() })
      .from(entry)
      .where(eq(entry.organizationId, organizationId))
    expect(total).toBe(1)
    const branch = await db.transaction((tx) =>
      getChartBranch(tx, organizationId, { memberId: directorId }, 1, 4)
    )
    expect(branch?.person.title).toBe('Founder')
    expect(branch?.totalReports).toBe(0)
  }
  await verifyBaseline()
  await db
    .update(sync)
    .set({ nextSyncAt: new Date(0) })
    .where(eq(sync.organizationId, organizationId))
  const resumesAt = requested.length
  status = await requestDirectorySync(organizationId)
  expect(requested[resumesAt]).toBe(throttleAt)
  expect(status.progress?.usersRead).toBeGreaterThan(throttleAt)
  let continuationTicks = 0
  while (status.progress && continuationTicks < 100) {
    await verifyBaseline()
    await runDirectorySync(organizationId, 'cron')
    const updated = await getDirectorySync(organizationId)
    if (!updated) throw new Error('Directory connection disappeared')
    status = updated
    continuationTicks++
  }
  expect(status).toMatchObject({
    state: 'scheduled',
    progress: null,
    lastError: null,
    retryAt: null,
  })
  expect(status.lastSuccessAt).toBeTruthy()
  expect(requested.filter((offset) => offset === 0)).toHaveLength(1)
  const branch = await db.transaction((tx) =>
    getChartBranch(tx, organizationId, { memberId: directorId }, 1, 4)
  )
  expect(branch?.person.title).toBe('Director')
  expect(branch?.totalReports).toBe(size - 1)
}, 90_000)

it('blocks provider access for an organization whose People rollout is disabled, including due work', async () => {
  await publishBaseline()
  const before = fetchPage.mock.calls.length
  const recent = await getDirectorySync(organizationId)
  vi.spyOn(flags, 'isFeatureEnabled').mockResolvedValue(false)
  await expect(
    configurePeopleSync.execute({ principal, input: { organizationId, config } })
  ).rejects.toMatchObject({ code: 'forbidden' })
  await db
    .update(sync)
    .set({ nextSyncAt: new Date(0) })
    .where(eq(sync.organizationId, organizationId))
  await runDirectorySync(organizationId, 'cron')
  expect(fetchPage.mock.calls.length).toBe(before)
  expect((await getDirectorySync(organizationId))?.lastSuccessAt).toBe(recent?.lastSuccessAt)
  const [{ total }] = await db
    .select({ total: count() })
    .from(entry)
    .where(eq(entry.organizationId, organizationId))
  expect(total).toBe(1)
})

it('never publishes a late page into a reconnected directory and keeps saved credentials out of status', async () => {
  await publishBaseline()
  const fetched = createDeferred<void>()
  const delayed = createDeferred<ReturnType<typeof jsonResponse>>()
  const replacement = 'test-token-reconnected'
  fetchPage.mockImplementation(async (_url, options) => {
    if (options.headers.Authorization === `SSWS ${replacement}`)
      return jsonResponse([person('new-director')])
    expect(options.headers.Authorization).toBe(`SSWS ${config.token}`)
    fetched.resolve()
    return delayed.promise
  })
  const old = requestDirectorySync(organizationId)
  await fetched.promise
  await disconnectDirectorySync(organizationId)
  try {
    const current = await configureDirectorySync(
      organizationId,
      { ...config, token: replacement },
      ownerId
    )
    expect(current.state).toBe('scheduled')
    expect(JSON.stringify(current)).not.toContain(replacement)
    const [stored] = await db
      .select({ credential: sync.encryptedCredential })
      .from(sync)
      .where(eq(sync.organizationId, organizationId))
    expect(stored.credential).toBeTruthy()
    expect(stored.credential).not.toContain(replacement)
  } finally {
    delayed.resolve(jsonResponse([person('stale-director')]))
    await old
  }
  const ids = await db
    .select({ id: entry.externalId })
    .from(entry)
    .where(eq(entry.organizationId, organizationId))
  expect(ids).toEqual([{ id: 'new-director' }])
})
