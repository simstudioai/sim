/**
 * The crawler on real PostgreSQL, from each provider's own API format to the assistant's memory
 * service over HTTP. Both ends are made up, but they decide as the real ones do, so a mistake shows
 * as someone reading what they should not, or not reading what they should.
 */
import { db } from '@sim/db'
import {
  assistantSourceAccount,
  assistantSourceItem,
  assistantSourceObservation,
  outboxEvent,
} from '@sim/db/schema'
import { generateId } from '@sim/utils/id'
import { compareStrings } from '@sim/utils/string'
import { asc, eq, sql } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.hoisted(() => {
  Object.assign(process.env, {
    NEXT_PUBLIC_FORCE_HOSTED: 'true',
    COPILOT_API_KEY: 'fixture',
    ASSISTANT_DOCUMENT_MEMORY: 'true',
  })
})
const service = vi.hoisted(() => ({ url: '' }))
const capacity = vi.hoisted(() => ({
  isReal: false,
  /** A budget that admits nobody, as one whose allowance is spent. */
  busy: undefined as string | undefined,
  leases: [] as Array<{
    providerId: string
    scope: string
    outcome?: string
    wait?: number
  }>,
}))
vi.mock('@/lib/mothership/server/agent-url', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/mothership/server/agent-url')>()),
  getMothershipBaseURL: async () => service.url,
}))
vi.mock('@/lib/credentials/managed-oauth', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/credentials/managed-oauth')>()),
  resolveManagedOAuthToken: async ({ credentialId }: { credentialId: string }) => ({
    accessToken: credentialId,
    refreshed: false,
  }),
}))
/** The budgets pace calls seconds apart. Only the tests about them wait for that. */
vi.mock('@/lib/core/rate-limiter/provider-capacity', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/core/rate-limiter/provider-capacity')>()
  return {
    ...actual,
    acquireProviderCapacity: async (
      input: Parameters<typeof actual.acquireProviderCapacity>[0]
    ) => {
      if (capacity.isReal) return actual.acquireProviderCapacity(input)
      if (input.providerId === capacity.busy) {
        const { ProviderCapacityDeferredError } =
          await import('@/lib/core/rate-limiter/provider-capacity-error')
        throw new ProviderCapacityDeferredError('admission_timeout', {
          providerId: input.providerId,
          retryAfterMs: 5000,
        })
      }
      const lease: (typeof capacity.leases)[number] = {
        providerId: input.providerId,
        scope: input.scope,
      }
      capacity.leases.push(lease)
      return {
        settle: async (outcome: string, wait?: number) => {
          Object.assign(lease, { outcome, wait })
          return wait ?? 0
        },
      }
    },
  }
})

import type { SourceItem } from '@/lib/mothership/generated/memory-sources'
import { listDueAccounts } from '@/lib/mothership/sources/access-sync'
import { sweepAccounts, withdrawAccount } from '@/lib/mothership/sources/accounts'
import { FakeConfluence } from '@/lib/mothership/sources/confluence.test-helpers'
import { inRequests } from '@/lib/mothership/sources/delivery'
import { FakeDrive } from '@/lib/mothership/sources/drive.test-helpers'
import {
  addOrganization,
  addPerson,
  bind,
  type Bound,
  deliverEvents,
  FakeMemory,
  FakeProviders,
  forgetEverything,
  interceptNetwork,
  items,
  list,
  passInterval,
  refresh,
  removeFixtures,
} from '@/lib/mothership/sources/fixtures.test-helpers'
import { refreshDueItems } from '@/lib/mothership/sources/item-refresh'
import {
  listDueSources,
  makeItemDue,
  makeItemReadAgain,
  observeItems,
} from '@/lib/mothership/sources/items'
import { FakeLinear } from '@/lib/mothership/sources/linear.test-helpers'
import { SOURCE_PROVIDERS } from '@/lib/mothership/sources/providers'
import { openSourceSession } from '@/lib/mothership/sources/session'
import { witnessOf } from '@/lib/mothership/sources/sightings'
import { FakeSlack, slackTime } from '@/lib/mothership/sources/slack.test-helpers'

const HOUR_MS = 60 * 60_000
const DAY_MS = 24 * HOUR_MS
const memory = new FakeMemory()
let providers: FakeProviders
let slack: FakeSlack
let linear: FakeLinear
let drive: FakeDrive
let confluence: FakeConfluence
let organizationId: string

beforeAll(async () => {
  service.url = await memory.start()
  interceptNetwork(service.url, () => providers)
})
afterAll(async () => {
  vi.restoreAllMocks()
  await memory.stop()
  await removeFixtures()
})
afterEach(() => expect(memory.invalid).toEqual([]))
beforeEach(async () => {
  await forgetEverything()
  memory.reset()
  capacity.isReal = false
  capacity.busy = undefined
  capacity.leases = []
  providers = new FakeProviders()
  slack = new FakeSlack(providers)
  linear = new FakeLinear(providers)
  drive = new FakeDrive(providers)
  confluence = new FakeConfluence(providers)
  organizationId = await addOrganization()
  memory.organizationId = organizationId
})

const addSlack = async (): Promise<Bound> => bind(await addPerson(organizationId), 'slack')
const addLinear = async (): Promise<Bound> => bind(await addPerson(organizationId), 'linear')
const addDrive = async (): Promise<Bound> => bind(await addPerson(organizationId), 'google-drive')
const addConfluence = async (): Promise<Bound> =>
  bind(await addPerson(organizationId), 'confluence')

describe('what each person finds', () => {
  it('is what their own account can open, read once for everyone and kept without secrets', async () => {
    const [ada, grace] = [await addLinear(), await addLinear()]
    linear.addTeam({ id: 'eng', name: 'Engineering' })
    linear.addTeam({ id: 'deals', name: 'Deals', members: [ada.credentialId] })
    const lunch = linear.addIssue({
      team: 'eng',
      title: 'Lunch',
      description: 'Friday?',
      comments: [{ author: 'Grace', body: 'Yes' }],
    })
    linear.addIssue({
      team: 'deals',
      title: 'Acme',
      description: `DB_PASSWORD=hunter2\nWe closed it\nUse ${'ghp_'}${'a1'.repeat(18)} until Friday`,
    })
    await list(ada, grace)
    await refresh()

    const readable = memory.readableBy(grace.token)
    expect(Object.keys(readable)).toEqual([lunch.id])
    expect(readable[lunch.id]).toMatch(/ENG-1 Lunch[\s\S]*Friday\?[\s\S]*Grace: Yes/)
    const all = Object.values(memory.readableBy(ada.token)).join('\n')
    expect(all).toContain('We closed it\nUse [REDACTED] until Friday')
    expect(all).not.toContain('hunter2')
    /** Each was read once, however many people can open it. */
    expect(linear.readsBy).toHaveLength(2)
    expect(memory.placesOf(ada.token)).toEqual(['Deals', 'Engineering'])
    expect(memory.placesOf(grace.token)).toEqual(['Engineering'])
  })

  it('follows them into a place without reading its documents again', async () => {
    const [ada, grace] = [await addLinear(), await addLinear()]
    const deals = linear.addTeam({
      id: 'deals',
      name: 'Deals',
      members: [ada.credentialId],
    })
    linear.addIssue({
      team: 'deals',
      title: 'Acme',
      description: 'We closed it',
    })
    await list(ada, grace)
    await refresh()
    const reads = linear.readsBy.length
    expect(memory.readableBy(grace.token)).toEqual({})

    deals.members = [ada.credentialId, grace.credentialId]
    await list(grace)
    await refresh()
    expect(Object.values(memory.readableBy(grace.token))).toEqual([
      expect.stringContaining('We closed it'),
    ])

    deals.members = [grace.credentialId]
    linear.addTeam({ id: 'eng', name: 'Engineering' })
    await list(ada)
    await refresh()
    expect(memory.readableBy(ada.token)).toEqual({})
    expect(memory.placesOf(ada.token)).toEqual(['Engineering'])
    expect(Object.values(memory.readableBy(grace.token))).toHaveLength(1)
    /** Nobody joining or leaving had the issue read again. */
    expect(linear.readsBy).toHaveLength(reads)
  })
})

describe('an account that cannot be listed in time', () => {
  it('stops counting once its evidence is a day old, so the rest of the organization still does', async () => {
    const [ada, grace] = [await addLinear(), await addLinear()]
    linear.addTeam({ id: 'eng', name: 'Engineering' })
    await list(ada, grace)
    await db
      .update(assistantSourceAccount)
      .set({ confirmedAt: new Date(Date.now() - 25 * HOUR_MS) })
      .where(eq(assistantSourceAccount.id, ada.accountId))
    linear.refuse = ({ token }) =>
      token === ada.credentialId
        ? Response.json(
            { errors: [{ message: 'Rate limit exceeded' }] },
            { status: 429, headers: { 'Retry-After': '120' } }
          )
        : undefined
    await list(ada)
    const [row] = await db
      .select()
      .from(assistantSourceAccount)
      .where(eq(assistantSourceAccount.id, ada.accountId))
    expect(row).toMatchObject({ status: 'paused', confirmedAt: null })
    expect(memory.placesOf(ada.token)).toEqual([])
    memory.freshUntil = null
    await list(grace)
    expect(memory.freshUntil).not.toBeNull()
    /** What it still has on record is no access to what is written from now on. */
    linear.addIssue({
      team: 'eng',
      title: 'After the pause',
      updatedAt: new Date().toISOString(),
    })
    await passInterval()
    await refresh()
    expect([...memory.documents.values()].map(({ access }) => access)).toEqual([[grace.token]])
  })

  it('is not listed again after a pause until what was found with it has been taken back', async () => {
    const [ada, grace] = [await addConfluence(), await addConfluence()]
    const x = confluence.add({
      id: 'x',
      readers: [ada.credentialId, grace.credentialId],
    })
    confluence.add({ id: 'y', readers: [ada.credentialId] })
    await list(ada, grace)
    await refresh()
    expect(Object.keys(memory.readableBy(ada.token))).toEqual(['x', 'y'])
    /** Paused while the memory cannot take the withdrawal, and losing x meanwhile. */
    const [row] = await db
      .select()
      .from(assistantSourceAccount)
      .where(eq(assistantSourceAccount.id, ada.accountId))
    await db.transaction((tx) => withdrawAccount(tx, row, 'paused'))
    memory.reject = (item) => (item.action === 'forget' ? 503 : undefined)
    await deliverEvents()
    await sweepAccounts(Date.now() + 60_000)
    x.readers = [grace.credentialId]
    await list(ada)
    memory.reject = undefined
    await deliverEvents()
    await list(ada)
    await refresh()
    expect(Object.keys(memory.readableBy(ada.token))).toEqual(['y'])
  })

  it('is set aside before its evidence runs out when it cannot be listed again in time', async () => {
    const [ada, grace] = [await addSlack(), await addSlack()]
    slack.add({ id: 'C1', name: 'general' })
    await list(ada, grace)
    await db
      .update(assistantSourceAccount)
      .set({ confirmedAt: new Date(Date.now() - 23.5 * HOUR_MS) })
      .where(eq(assistantSourceAccount.id, ada.accountId))
    slack.refuse = ({ token }) =>
      token === ada.credentialId ? Response.json({ ok: false }, { status: 500 }) : undefined
    await list(ada)
    const [row] = await db
      .select()
      .from(assistantSourceAccount)
      .where(eq(assistantSourceAccount.id, ada.accountId))
    expect(row).toMatchObject({ status: 'paused', confirmedAt: null })
    memory.freshUntil = null
    await list(grace)
    expect(memory.freshUntil).not.toBeNull()
  })

  it('is listed in full on its other sites while one of them refuses it', async () => {
    const ada = await addConfluence()
    const refusing = '22222222-2222-4222-8222-222222222222'
    confluence.sitesOf[ada.credentialId] = [
      { id: '11111111-1111-4111-8111-111111111111', url: 'https://acme.atlassian.net' },
      { id: refusing, url: 'https://other.atlassian.net' },
    ]
    confluence.refuse = ({ url }) =>
      url.pathname.includes(refusing)
        ? Response.json({ message: 'Forbidden' }, { status: 403 })
        : undefined
    confluence.add({ id: 'plans', readers: [ada.credentialId] })
    await list(ada)
    await refresh()
    const [account] = await db
      .select()
      .from(assistantSourceAccount)
      .where(eq(assistantSourceAccount.id, ada.accountId))
    expect(account).toMatchObject({ status: 'active', syncState: null })
    expect(account.confirmedAt).not.toBeNull()
    expect(memory.placesOf(ada.token)).toEqual(['HR'])
    expect(Object.keys(memory.readableBy(ada.token))).toEqual(['plans'])
  })

  it('gives an account back what was found with it when it comes back after a pause', async () => {
    const [ada, grace] = [await addLinear(), await addLinear()]
    linear.addTeam({ id: 'eng', name: 'Engineering' })
    linear.addIssue({ team: 'eng', title: 'Hello' })
    await list(ada, grace)
    await refresh()
    const [row] = await db
      .select()
      .from(assistantSourceAccount)
      .where(eq(assistantSourceAccount.id, ada.accountId))
    await db.transaction((tx) => withdrawAccount(tx, row, 'paused'))
    await deliverEvents()
    expect(memory.readableBy(ada.token)).toEqual({})
    await list(ada)
    await passInterval()
    await refresh()
    expect(Object.keys(memory.readableBy(ada.token))).toHaveLength(1)
  })
})

describe('a listing that finds less than before', () => {
  it('takes nothing away until a second one agrees, and never by a partial one', async () => {
    const ada = await addDrive()
    const every = Array.from({ length: 12 }, (_, n) =>
      drive.addFolder({ id: `folder-${n}`, readers: [ada.credentialId] })
    )
    let isIncomplete = false
    const shows = (folders: typeof every) => {
      drive.files = folders
    }
    drive.refuse = ({ url }) =>
      isIncomplete && !url.pathname.endsWith('/drives')
        ? Response.json({
            files: drive.files.map(({ readers, text, ...file }) => file),
            incompleteSearch: true,
          })
        : undefined
    const seen = async () =>
      (
        await db
          .select()
          .from(assistantSourceObservation)
          .where(eq(assistantSourceObservation.accountId, ada.accountId))
      ).length
    await list(ada)
    expect(await seen()).toBe(12)
    expect(memory.placesOf(ada.token)).toHaveLength(12)

    shows([])
    await list(ada)
    expect(await seen()).toBe(12)
    shows(every)
    await list(ada)
    shows([])
    await list(ada)
    expect(await seen()).toBe(12)
    await list(ada)
    expect(await seen()).toBe(0)
    expect(memory.placesOf(ada.token)).toEqual([])

    shows(every)
    await list(ada)
    memory.requests = []
    shows(every.slice(0, 11))
    isIncomplete = true
    await list(ada)
    expect(await seen()).toBe(12)
    expect(JSON.stringify(memory.requests)).not.toContain('"complete"')

    /** Evidence does not outlive its day, however often a listing is cut short. */
    await db
      .update(assistantSourceAccount)
      .set({ confirmedAt: new Date(Date.now() - 13 * HOUR_MS) })
      .where(eq(assistantSourceAccount.id, ada.accountId))
    await list(ada)
    expect(await seen()).toBe(11)
    expect(memory.placesOf(ada.token)).toHaveLength(11)

    /** A short listing that finds almost nothing waits for a second, however old the evidence. */
    await db
      .update(assistantSourceAccount)
      .set({ confirmedAt: new Date(Date.now() - 13 * HOUR_MS) })
      .where(eq(assistantSourceAccount.id, ada.accountId))
    shows(every.slice(0, 1))
    await list(ada)
    expect(await seen()).toBe(11)
    await list(ada)
    expect(await seen()).toBe(1)
    expect(memory.placesOf(ada.token)).toHaveLength(1)
  })

  it('sends a long list of places in pages of one run, saying it is complete only on the last', async () => {
    const ada = await addSlack()
    /** Enough said about each that pages have to go in more than one request. */
    for (let n = 0; n < 2_500; n++)
      slack.add({
        id: `C${n}`,
        name: `channel-${n}`,
        topic: `${n} `.padEnd(990, 'x'),
      })
    await list(ada)
    const sent = memory.requests
      .map(({ items }) => items.filter(({ action }) => action === 'observe'))
      .filter((observes) => observes.length)
    const pages = sent.flat()
    expect(pages.flatMap((page) => ('nodes' in page ? page.nodes : []))).toHaveLength(2_500)
    for (const { items } of memory.requests)
      expect(JSON.stringify(items).length).toBeLessThanOrEqual(2_000_000)
    const started = pages.map((page) => ('runStartedAt' in page ? page.runStartedAt : undefined))
    expect(started.every((at) => typeof at === 'string' && at === started[0])).toBe(true)
    expect(pages.map((page) => 'complete' in page && page.complete === true)).toEqual([
      false,
      false,
      false,
      false,
      true,
    ])
    /** Fewer requests than pages, the last page alone and last. */
    expect(sent.length).toBeLessThan(pages.length)
    expect(sent.at(-1)).toHaveLength(1)
  })

  it('sends places in pages small enough to go whole, however much each says once encoded', async () => {
    const ada = await addSlack()
    /** Quotes double once escaped, and each euro sign takes three bytes. */
    const said = (n: number) => `${n} `.padEnd(990, '"€')
    for (let n = 0; n < 1_000; n++) slack.add({ id: `C${n}`, name: said(n), topic: said(n) })
    await list(ada)
    for (const request of memory.requests)
      expect(Buffer.byteLength(JSON.stringify(request), 'utf8')).toBeLessThanOrEqual(2_000_000)
    const pages = memory.requests
      .flatMap(({ items }) => items)
      .filter((item) => item.action === 'observe')
    expect(pages.flatMap((page) => ('nodes' in page ? page.nodes : []))).toHaveLength(1_000)
    const started = pages.map((page) => ('runStartedAt' in page ? page.runStartedAt : undefined))
    expect(new Set(started).size).toBe(1)
    expect(pages.map((page) => 'complete' in page && page.complete === true)).toEqual([
      ...pages.slice(1).map(() => false),
      true,
    ])
  })

  it('hands a long delivery on between its requests, not only between reads', async () => {
    const ada = await addSlack()
    /** Enough said about each that a read of pages goes in more than one request. */
    for (let n = 0; n < 2_500; n++)
      slack.add({ id: `C${n}`, name: `channel-${n}`, topic: `${n} `.padEnd(990, 'x') })
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() })
    memory.reject = () => {
      vi.setSystemTime(Date.now() + 60_000)
      return undefined
    }
    try {
      await list(ada)
      for (let run = 0; run < 6; run++) await deliverEvents()
    } finally {
      memory.reject = undefined
      vi.useRealTimers()
    }
    const pages = memory.requests.flatMap(({ items }) =>
      items.filter(({ action }) => action === 'observe')
    )
    /** Each place once, in pages numbered once, the last of them alone saying it is complete. */
    expect(new Set(pages.map(({ itemId }) => itemId)).size).toBe(pages.length)
    expect(pages.flatMap((page) => ('nodes' in page ? page.nodes : []))).toHaveLength(2_500)
    expect(pages.map((page) => 'complete' in page && page.complete === true)).toEqual([
      false,
      false,
      false,
      false,
      true,
    ])
    expect(memory.placesOf(ada.token)).toHaveLength(2_500)
    const handedOn = await db
      .select()
      .from(outboxEvent)
      .where(sql`${outboxEvent.payload} ->> 'resume' IS NOT NULL`)
    expect(handedOn.length).toBeGreaterThan(1)
  })

  it('hands a long delivery on between the sites of one account', async () => {
    const ada = await addConfluence()
    confluence.sitesOf[ada.credentialId] = [
      { id: '11111111-1111-4111-8111-111111111111', url: 'https://acme.atlassian.net' },
      { id: '22222222-2222-4222-8222-222222222222', url: 'https://beta.atlassian.net' },
    ]
    await list(ada)
    memory.reset()
    memory.organizationId = organizationId
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() })
    memory.reject = () => {
      vi.setSystemTime(Date.now() + 60_000)
      return undefined
    }
    try {
      await list(ada)
      for (let run = 0; run < 3; run++) await deliverEvents()
    } finally {
      memory.reject = undefined
      vi.useRealTimers()
    }
    expect(memory.placesOf(ada.token)).toEqual(['HR', 'HR'])
    const handedOn = await db
      .select()
      .from(outboxEvent)
      .where(sql`${outboxEvent.payload} -> 'resume' ->> 'after' = ''`)
    expect(handedOn).toHaveLength(1)
  })

  it('hands what is left of a long delivery to another run, which sends each page once', async () => {
    const ada = await addSlack()
    for (let n = 0; n < 2_500; n++) slack.add({ id: `C${n}`, name: `channel-${n}` })
    /** The memory answers slowly, so the first run's time is up after its first read of places. */
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() })
    memory.reject = () => {
      vi.setSystemTime(Date.now() + 60_000)
      return undefined
    }
    try {
      await list(ada)
      await deliverEvents()
    } finally {
      memory.reject = undefined
      vi.useRealTimers()
    }
    const pages = memory.requests.flatMap(({ items }) =>
      items.filter(({ action }) => action === 'observe')
    )
    expect(new Set(pages.map(({ itemId }) => itemId)).size).toBe(pages.length)
    expect(pages.map((page) => 'complete' in page && page.complete === true)).toEqual([
      false,
      false,
      false,
      false,
      true,
    ])
    expect(memory.placesOf(ada.token)).toHaveLength(2_500)
    const handedOn = await db
      .select()
      .from(outboxEvent)
      .where(sql`${outboxEvent.payload} ->> 'resume' IS NOT NULL`)
    expect(handedOn).toHaveLength(1)
  })

  it('lists an account that held removals again while its evidence still counts', async () => {
    const ada = await addDrive()
    for (let n = 0; n < 12; n++) drive.addFolder({ id: `folder-${n}`, readers: [ada.credentialId] })
    await list(ada)
    const confirmedAt = new Date(Date.now() - 11 * HOUR_MS)
    await db
      .update(assistantSourceAccount)
      .set({ confirmedAt })
      .where(eq(assistantSourceAccount.id, ada.accountId))
    drive.files = []
    await list(ada)
    const [row] = await db
      .select()
      .from(assistantSourceAccount)
      .where(eq(assistantSourceAccount.id, ada.accountId))
    expect(row.heldRunId).toEqual(expect.any(String))
    expect(row.nextSyncAt.getTime()).toBeLessThanOrEqual(confirmedAt.getTime() + 12 * HOUR_MS)
  })

  it('sends a listing that finds nothing as an empty last page, once a second one agrees', async () => {
    const ada = await addSlack()
    slack.add({ id: 'C1', name: 'general' })
    await list(ada)
    expect(memory.placesOf(ada.token)).toHaveLength(1)
    slack.channels = []
    await list(ada)
    expect(memory.placesOf(ada.token)).toHaveLength(1)
    memory.requests = []
    await list(ada)
    const last = memory.requests
      .flatMap(({ items }) => items)
      .filter((item) => item.action === 'observe')
      .at(-1)
    expect(last).toMatchObject({ nodes: [], complete: true })
    expect(memory.placesOf(ada.token)).toEqual([])
  })

  it('takes away only what two short listings both missed', async () => {
    const ada = await addDrive()
    const every = Array.from({ length: 24 }, (_, n) =>
      drive.addFolder({ id: `folder-${n}`, readers: [ada.credentialId] })
    )
    const named = (from: number, to: number) =>
      Array.from({ length: to - from }, (_, n) => `folder-${from + n}`).sort()
    const seen = async () =>
      (
        await db
          .select({ id: assistantSourceItem.externalId })
          .from(assistantSourceObservation)
          .innerJoin(
            assistantSourceItem,
            eq(assistantSourceItem.id, assistantSourceObservation.itemId)
          )
          .where(eq(assistantSourceObservation.accountId, ada.accountId))
      )
        .map(({ id }) => id)
        .sort()
    await list(ada)
    drive.files = every.slice(0, 5)
    await list(ada)
    expect(await seen()).toHaveLength(24)
    /** Someone's own read between the two still counts for the first. */
    const [account] = await db
      .select()
      .from(assistantSourceAccount)
      .where(eq(assistantSourceAccount.id, ada.accountId))
    const [first] = await db
      .select()
      .from(assistantSourceItem)
      .where(eq(assistantSourceItem.externalId, 'folder-0'))
    await observeItems(db, SOURCE_PROVIDERS['google-drive'], witnessOf(account), [first.id])

    drive.files = every.slice(5, 10)
    await list(ada)
    expect(await seen()).toEqual(named(0, 10))
    expect(memory.placesOf(ada.token)).toHaveLength(10)
    const [after] = await db
      .select()
      .from(assistantSourceAccount)
      .where(eq(assistantSourceAccount.id, ada.accountId))
    expect(after.nextSyncAt.getTime()).toBeGreaterThan(Date.now())

    /** What only the first found waits on the next, which misses it too. */
    drive.files = every.slice(5, 9)
    await list(ada)
    expect(await seen()).toEqual(named(5, 10))
  })

  it('goes on taking away what a second listing agreed on, more than one listing can', async () => {
    const ada = await addSlack()
    slack.add({ id: 'C1', name: 'general' })
    await list(ada)
    /** Thousands of channels the account had and can no longer see. */
    await db.execute(sql`
      INSERT INTO ${assistantSourceItem}
        (id, organization_id, provider, tenant, type, external_id, name, version, is_document)
      SELECT 'gone-' || n, ${organizationId}, 'slack', 'T1', 'channel', 'X' || n, '#x' || n, '1', false
      FROM generate_series(1, 5100) AS n`)
    await db.execute(sql`
      INSERT INTO ${assistantSourceObservation} (item_id, account_id, run_id)
      SELECT 'gone-' || n, ${ada.accountId}, 'earlier' FROM generate_series(1, 5100) AS n`)
    const seen = async () =>
      (
        await db
          .select()
          .from(assistantSourceObservation)
          .where(eq(assistantSourceObservation.accountId, ada.accountId))
      ).length
    await list(ada)
    expect(await seen()).toBe(5101)
    await list(ada)
    await list(ada)
    expect(await seen()).toBe(1)
  })

  it('keeps the assistant relying on sources only as long as the stalest account was confirmed', async () => {
    const [ada, grace] = [await addSlack(), await addSlack()]
    slack.add({ id: 'C1', name: 'general' })
    await list(ada, grace)
    const confirmedAt = new Date(Date.now() - 20 * HOUR_MS)
    await db
      .update(assistantSourceAccount)
      .set({ confirmedAt })
      .where(eq(assistantSourceAccount.id, grace.accountId))
    await list(ada)
    expect(memory.freshUntil).toBe(new Date(confirmedAt.getTime() + DAY_MS).toISOString())
  })
})

describe('refreshing documents', () => {
  it('reads each once however many workers there are, taking turns with the connections', async () => {
    const people = [await addLinear(), await addLinear(), await addLinear()]
    /** More than one worker's claim holds, so the connections take turns. */
    for (let n = 0; n < 45; n++) {
      if (n % 15 === 0) linear.addTeam({ id: `team-${n / 15}`, name: `Team ${n / 15}` })
      linear.addIssue({
        team: `team-${Math.floor(n / 15)}`,
        title: `Topic ${n}`,
      })
    }
    await list(...people)
    await Promise.all([refresh(), refresh(), refresh(), refresh()])
    await refresh()
    expect(Object.keys(memory.readableBy(people[0].token))).toHaveLength(45)
    expect(linear.readsBy).toHaveLength(45)
    expect(new Set(linear.readsBy).size).toBeGreaterThan(1)
  })

  it('keeps a document open until it has been quiet for a day, and opens it again when it changes', async () => {
    const ada = await addLinear()
    linear.addTeam({ id: 'eng', name: 'Engineering' })
    const issue = linear.addIssue({
      team: 'eng',
      title: 'Ship it?',
      updatedAt: new Date(Date.now() - 2 * HOUR_MS).toISOString(),
    })
    await list(ada)
    await refresh()
    expect(memory.saved(issue.id)).toMatchObject({ open: true })
    expect(await refresh()).toBe(0)

    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 30 * HOUR_MS })
    try {
      await refresh()
      expect(memory.saved(issue.id)).toMatchObject({ open: false })
      linear.change(issue, { comments: [{ author: 'Ada', body: 'Shipped' }] })
      await passInterval()
      await refresh()
      expect(memory.saved(issue.id)).toMatchObject({
        open: true,
        content: expect.stringContaining('Shipped'),
      })
    } finally {
      vi.useRealTimers()
    }
  })

  it('asks the next person when one can no longer open a page, and drops it when nobody can', async () => {
    const people = [
      await bind(await addPerson(organizationId), 'confluence'),
      await bind(await addPerson(organizationId), 'confluence'),
    ]
    const page = {
      readers: people.map(({ credentialId }) => credentialId),
      version: 1,
    }
    providers.on('api.atlassian.com', ({ url, token }) => {
      if (url.pathname.endsWith('accessible-resources'))
        return [
          {
            id: '11111111-1111-4111-8111-111111111111',
            url: 'https://acme.atlassian.net',
            scopes: ['read:confluence-content.all'],
          },
        ]
      const shown = {
        id: '7',
        title: 'Handbook',
        status: 'current',
        spaceId: '5',
        version: {
          number: page.version,
          createdAt: '2026-01-02T03:04:05.000Z',
        },
        _links: {
          base: 'https://acme.atlassian.net/wiki',
          webui: '/spaces/HR/pages/7',
        },
      }
      if (url.pathname.endsWith('/spaces')) return { results: [{ id: '5', key: 'HR', name: 'HR' }] }
      const opens = page.readers.includes(token)
      if (url.pathname.endsWith('/spaces/5/pages')) return { results: opens ? [shown] : [] }
      return opens
        ? {
            ...shown,
            body: { storage: { value: `<p>Version ${page.version}</p>` } },
          }
        : Response.json({ message: 'No content found' }, { status: 404 })
    })
    await list(...people)
    await refresh()
    expect(memory.saved('7')).toMatchObject({
      title: 'Handbook',
      content: 'Version 1',
      modifiedAt: '2026-01-02T03:04:05.000Z',
      place: { type: 'space', externalId: '5' },
      access: people.map(({ token }) => token).sort(),
    })

    page.version = 2
    await list(people[1])
    /** Whoever is asked next is the one who can no longer open it. */
    const [asked] = await db
      .select()
      .from(assistantSourceAccount)
      .where(eq(assistantSourceAccount.organizationId, organizationId))
      .orderBy(sql`${assistantSourceAccount.lastUsedAt} ASC NULLS FIRST`)
    const remaining = people.filter(({ accountId }) => accountId !== asked.id)
    page.readers = remaining.map(({ credentialId }) => credentialId)
    await refresh()
    await refresh()
    expect(memory.readableBy(asked.accountToken)).toEqual({})
    /** Not even for a moment. */
    const [firstSave] = memory.requests
      .flatMap(({ items }) => items)
      .filter((item) => item.action === 'save' && item.content === 'Version 2')
    expect(firstSave).toMatchObject({
      access: remaining.map(({ token }) => token).sort(),
    })
    expect(memory.readableBy(...remaining.map(({ token }) => token))).toEqual({
      '7': 'Version 2',
    })

    page.version = 3
    await list(...remaining)
    page.readers = []
    await refresh()
    await refresh()
    expect(memory.documents.size).toBe(0)
    expect((await items(organizationId))['7']).toMatchObject({
      status: 'gone',
      refreshAt: null,
    })
  })

  it('notices a change that came while the document was being read', async () => {
    const ada = await addConfluence()
    const page = confluence.add({
      id: 'plan',
      readers: [ada.credentialId],
      text: 'Version 1',
    })
    /** The read answers with what was there when it began, as the page changes meanwhile. */
    confluence.refuse = async ({ url }) => {
      if (!url.pathname.endsWith('/pages/plan')) return undefined
      confluence.refuse = undefined
      const read = confluence.answerFor(page)
      confluence.change(page, 'Version 2')
      await list(ada)
      return Response.json(read)
    }
    await list(ada)
    await refresh()
    expect(memory.readableBy(ada.token)).toEqual({ plan: 'Version 2' })
  })

  it('gives a document read while someone joined its place their access too', async () => {
    const [ada, grace] = [await addLinear(), await addLinear()]
    const deals = linear.addTeam({
      id: 'deals',
      name: 'Deals',
      members: [ada.credentialId],
    })
    const issue = linear.addIssue({ team: 'deals', title: 'Price?' })
    await list(ada, grace)
    /** Grace joins, and her team's access is passed on, while the issue is still being read. */
    linear.refuse = async ({ body }) => {
      if (!/issue\s*\(\s*id/.test(String(body.query))) return undefined
      linear.refuse = undefined
      deals.members = [ada.credentialId, grace.credentialId]
      await list(grace)
      await refresh()
      return undefined
    }
    await refresh()
    await refresh()
    expect(Object.keys(memory.readableBy(grace.token))).toEqual([issue.id])
  })

  it('keeps a request made while a worker held a document, though it asks for the same time', async () => {
    const [ada, bob, cy] = [await addConfluence(), await addConfluence(), await addConfluence()]
    const everyone = [ada, bob, cy].map(({ credentialId }) => credentialId)
    const x = confluence.add({ id: 'x', readers: everyone, text: 'X 1' })
    confluence.add({ id: 'y', readers: everyone, text: 'Y 1' })
    await list(ada, bob, cy)
    await refresh()
    /** Bob loses x as it changes, so x is first in line; Cy loses it while it is being read. */
    confluence.change(x, 'X 2')
    x.readers = [ada.credentialId, cy.credentialId]
    await list(cy, bob)
    confluence.refuse = async ({ url }) => {
      if (!url.pathname.endsWith('/pages/x')) return undefined
      confluence.refuse = undefined
      const read = confluence.answerFor(x)
      x.readers = [ada.credentialId]
      await list(cy)
      return Response.json(read)
    }
    await refresh()
    await refresh()
    expect(memory.readableBy(cy.token)).toEqual({ y: 'Y 1' })
    expect(memory.readableBy(ada.token)).toEqual({ x: 'X 2', y: 'Y 1' })
  })

  it('takes a changed page from someone who lost it even while nobody can read it', async () => {
    const [ada, bob] = [
      await bind(await addPerson(organizationId), 'confluence'),
      await bind(await addPerson(organizationId), 'confluence'),
    ]
    const page = {
      readers: [ada.credentialId, bob.credentialId],
      version: 1,
      isBroken: false,
    }
    providers.on('api.atlassian.com', ({ url, token }) => {
      if (url.pathname.endsWith('accessible-resources'))
        return [
          {
            id: '11111111-1111-4111-8111-111111111111',
            url: 'https://acme.atlassian.net',
            scopes: ['read:confluence-content.all'],
          },
        ]
      const shown = {
        id: '7',
        title: 'Handbook',
        status: 'current',
        spaceId: '5',
        version: {
          number: page.version,
          createdAt: '2026-01-02T03:04:05.000Z',
        },
        _links: {
          base: 'https://acme.atlassian.net/wiki',
          webui: '/spaces/HR/pages/7',
        },
      }
      if (url.pathname.endsWith('/spaces')) return { results: [{ id: '5', key: 'HR', name: 'HR' }] }
      const opens = page.readers.includes(token)
      if (url.pathname.endsWith('/spaces/5/pages')) return { results: opens ? [shown] : [] }
      if (page.isBroken) return Response.json({ message: 'Internal error' }, { status: 500 })
      return opens
        ? {
            ...shown,
            body: { storage: { value: `<p>Version ${page.version}</p>` } },
          }
        : Response.json({ message: 'No content found' }, { status: 404 })
    })
    await list(ada, bob)
    await refresh()
    page.version = 2
    page.readers = [ada.credentialId]
    page.isBroken = true
    await list(ada, bob)
    await refresh()
    expect(memory.readableBy(bob.token)).toEqual({})
    expect(memory.readableBy(ada.token)).toEqual({ '7': 'Version 1' })
  })

  it('shows a changed page to neither who lost it nor who is new while the provider asks to wait', async () => {
    const [ada, bob, cy] = [await addConfluence(), await addConfluence(), await addConfluence()]
    const readers = [ada.credentialId, bob.credentialId]
    const pages = ['x', 'y'].map((id) => confluence.add({ id, readers, text: `${id} 1` }))
    await list(ada, bob, cy)
    await refresh()
    for (const page of pages) {
      confluence.change(page, `${page.id} 2`)
      page.readers = [ada.credentialId, cy.credentialId]
    }
    confluence.refuse = ({ url }) =>
      /\/pages\/[xy]$/.test(url.pathname)
        ? Response.json(
            { message: 'Rate limited' },
            { status: 429, headers: { 'Retry-After': '120' } }
          )
        : undefined
    await list(ada, bob, cy)
    await refreshDueItems(Date.now() + 60_000)
    expect(memory.readableBy(bob.token)).toEqual({})
    expect(memory.readableBy(cy.token)).toEqual({})
    confluence.refuse = undefined
    await db.update(assistantSourceItem).set({ refreshAt: new Date(0) })
    await refreshDueItems(Date.now() + 60_000)
    expect(memory.readableBy(bob.token)).toEqual({})
    for (const { token } of [ada, cy])
      expect(memory.readableBy(token)).toEqual({ x: 'x 2', y: 'y 2' })
  })

  it('takes out the other copies whose readers changed when the memory fails one of them, while the provider asks to wait', async () => {
    const [ada, bob] = [await addConfluence(), await addConfluence()]
    const pages = ['x', 'y'].map((id) =>
      confluence.add({ id, readers: [ada.credentialId, bob.credentialId], text: `${id} 1` })
    )
    await list(ada, bob)
    await refresh()
    for (const page of pages) {
      confluence.change(page, `${page.id} 2`)
      page.readers = [ada.credentialId]
    }
    confluence.refuse = ({ url }) =>
      /\/pages\/[xy]$/.test(url.pathname)
        ? Response.json(
            { message: 'Rate limited' },
            { status: 429, headers: { 'Retry-After': '120' } }
          )
        : undefined
    memory.reject = (item) =>
      item.action === 'remove' && item.externalId === 'x' ? 503 : undefined
    await list(ada, bob, bob)
    await refreshDueItems(Date.now() + 60_000)
    expect(Object.keys(memory.readableBy(bob.token))).toEqual(['x'])
  })

  it("spends none of an item's attempts while the memory turns every request away", async () => {
    const [ada, bob] = [await addConfluence(), await addConfluence()]
    const page = confluence.add({ id: 'x', readers: [ada.credentialId, bob.credentialId] })
    await list(ada, bob)
    await refresh()
    page.readers = [ada.credentialId]
    await list(ada, bob)
    memory.status = 401
    await refreshDueItems(Date.now() + 60_000)
    const [document] = await db
      .select()
      .from(assistantSourceItem)
      .where(eq(assistantSourceItem.isDocument, true))
    expect(document.attempts).toBe(0)
    memory.status = 200
    await refreshDueItems(Date.now() + 60_000)
    expect(memory.readableBy(bob.token)).toEqual({})
  })

  it('sends no more of a document the memory refused, and reads it again only once it changes', async () => {
    const [ada, grace] = [await addLinear(), await addLinear()]
    const deals = linear.addTeam({ id: 'deals', name: 'Deals', members: [ada.credentialId] })
    linear.addIssue({ team: 'deals', title: 'Refused' })
    memory.refuse = ({ action }) => action === 'save'
    await list(ada, grace)
    await refresh()
    const reads = linear.readsBy.length
    memory.requests = []
    deals.members = [ada.credentialId, grace.credentialId]
    await list(grace)
    await passInterval()
    await refresh()
    await refresh()
    expect(linear.readsBy).toHaveLength(reads)
    const sent = memory.requests.flatMap(({ items }) => items).map(({ action }) => action)
    expect(sent.filter((action) => ['save', 'remove', 'retag'].includes(action))).toEqual([])
  })

  it.each([
    ['when it is next due', 'due'],
    ['while documents are off', 'off'],
    ['when reading it again fails', 'failing'],
  ] as const)(
    'takes away what a refused save left rather than pass it on to a new reader, %s',
    async (_when, how) => {
      const [ada, grace] = [await addLinear(), await addLinear()]
      const deals = linear.addTeam({ id: 'deals', name: 'Deals', members: [ada.credentialId] })
      const issue = linear.addIssue({ team: 'deals', title: 'Price?' })
      await list(ada, grace)
      await refresh()
      expect(Object.keys(memory.readableBy(ada.token))).toEqual([issue.id])
      /** The new version is refused, and so is taking the old one away. */
      linear.change(issue, { title: 'Price!' })
      memory.refuse = ({ action }) => action === 'save' || action === 'remove'
      await passInterval()
      await refresh()
      memory.refuse = undefined
      deals.members = [ada.credentialId, grace.credentialId]
      await list(grace)
      await passInterval()
      await refresh()
      expect(memory.readableBy(grace.token)).toEqual({})
      const [row] = await db
        .select()
        .from(assistantSourceItem)
        .where(eq(assistantSourceItem.externalId, issue.id))
      /** Due to be read again, the read is answered that documents are off, or fails. */
      if (how === 'due') await makeItemDue(row.id)
      else await makeItemReadAgain(row.id)
      memory.isOff = how === 'off'
      if (how === 'failing')
        linear.refuse = ({ body }) =>
          /issue\s*\(\s*id/.test(String(body.query))
            ? Response.json({ message: 'Unavailable' }, { status: 500 })
            : undefined
      await refresh()
      linear.refuse = undefined
      expect(memory.readableBy(ada.token, grace.token)).toEqual({})
    }
  )

  it('passes on again access the memory took for out of date', async () => {
    const [ada, grace] = [await addLinear(), await addLinear()]
    const deals = linear.addTeam({ id: 'deals', name: 'Deals', members: [ada.credentialId] })
    const issue = linear.addIssue({ team: 'deals', title: 'Price?' })
    await list(ada, grace)
    await refresh()
    const [key] = memory.documents.keys()
    memory.latest.set(key, new Date(Date.now() + HOUR_MS).toISOString())
    deals.members = [ada.credentialId, grace.credentialId]
    await list(grace)
    await refresh()
    expect(memory.readableBy(grace.token)).toEqual({})
    memory.latest.set(key, new Date(0).toISOString())
    await refresh()
    expect(Object.keys(memory.readableBy(grace.token))).toEqual([issue.id])
  })

  it('saves what changed while someone joining its place had the place retagged', async () => {
    const [ada, grace] = [await addLinear(), await addLinear()]
    const deals = linear.addTeam({
      id: 'deals',
      name: 'Deals',
      members: [ada.credentialId],
    })
    const issue = linear.addIssue({
      team: 'deals',
      title: 'Price?',
      description: 'Version 1',
    })
    await list(ada, grace)
    await refresh()
    linear.change(issue, { description: 'Version 2' })
    await passInterval()
    /** Grace joins, and her team is retagged by another worker, while the change is being read. */
    linear.refuse = async ({ body }) => {
      if (!/issue\s*\(\s*id/.test(String(body.query))) return undefined
      linear.refuse = undefined
      deals.members = [ada.credentialId, grace.credentialId]
      await list(grace)
      await refresh()
      return undefined
    }
    await refresh()
    await refresh()
    for (const { token } of [ada, grace])
      expect(memory.readableBy(token)[issue.id]).toContain('Version 2')
  })

  it('puts off a document that fails, and goes on with the rest of its source', async () => {
    const ada = await addLinear()
    linear.addTeam({ id: 'eng', name: 'Engineering' })
    const poison = linear.addIssue({ team: 'eng', title: 'Poison' })
    linear.addIssue({ team: 'eng', title: 'Hello' })
    /** Nothing is delivered yet, and no attempt is spent. */
    memory.status = 401
    await list(ada)
    await refresh()
    memory.status = 200
    memory.reject = (item) =>
      item.action === 'save' && item.content.includes('Poison') ? 413 : undefined
    /** It leads every claim, as one that fails over and over would. */
    await db
      .update(assistantSourceItem)
      .set({ refreshAt: new Date(0) })
      .where(eq(assistantSourceItem.externalId, poison.id))
    await refresh()
    expect(Object.values(memory.readableBy(ada.token))).toEqual([expect.stringContaining('Hello')])
    expect((await items(organizationId))[poison.id]).toMatchObject({
      attempts: 1,
    })
  })

  it.each([
    ['given their new access', 'retag'],
    ['taken away', 'remove'],
  ] as const)(
    'has every other document %s while the memory fails one of them',
    async (_what, action) => {
      const [ada, bob] = [await addConfluence(), await addConfluence()]
      const pages = Array.from({ length: 45 }, (_, n) =>
        confluence.add({ id: `p${n}`, readers: [ada.credentialId, bob.credentialId] })
      )
      await list(ada, bob)
      await refresh()
      expect(Object.keys(memory.readableBy(bob.token))).toHaveLength(45)
      /** Bob loses every page, and for a removal so does Ada; a second listing agrees each time. */
      const keep = action === 'retag' ? [ada.credentialId] : []
      for (const page of pages) page.readers = keep
      await list(bob, bob)
      if (action === 'remove') await list(ada, ada)
      /** The memory fails any request holding p0's change, and p0 leads every claim. */
      memory.reject = (item) =>
        item.action === action && item.externalId === 'p0' ? 503 : undefined
      await db
        .update(assistantSourceItem)
        .set({
          refreshAt: sql`CASE WHEN ${assistantSourceItem.externalId} = 'p0'
            THEN ${new Date(0).toISOString()}::timestamp
            ELSE ${new Date(1000).toISOString()}::timestamp END`,
        })
        .where(eq(assistantSourceItem.isDocument, true))
      await refresh()
      expect(Object.keys(memory.readableBy(bob.token))).toEqual(['p0'])
      const p0 = (await items(organizationId)).p0
      expect(p0.refreshAt?.getTime()).toBeGreaterThan(Date.now())
    }
  )

  it('stops for an outage once the memory fails a few documents in a row, though places that need no memory come between them', async () => {
    const ada = await addLinear()
    for (const team of ['t0', 't1', 't2', 't3']) {
      linear.addTeam({ id: team, name: team })
      for (const title of ['a', 'b']) linear.addIssue({ team, title })
    }
    await list(ada)
    await refresh()
    await passInterval()
    /** Every issue needs reading, and places that the memory has nothing to do for come between them. */
    const rows = Object.values(await items(organizationId)).sort((a, b) =>
      a.isDocument === b.isDocument ? compareStrings(a.id, b.id) : a.isDocument ? -1 : 1
    )
    const documents = rows.filter(({ isDocument }) => isDocument)
    const places = rows.filter(({ isDocument }) => !isDocument)
    for (const [n, row] of documents.entries())
      await db
        .update(assistantSourceItem)
        .set({ version: 'changed', refreshAt: new Date(2 * n) })
        .where(eq(assistantSourceItem.id, row.id))
    for (const [n, row] of places.entries())
      await db
        .update(assistantSourceItem)
        .set({ refreshAt: new Date(2 * n + 1) })
        .where(eq(assistantSourceItem.id, row.id))
    memory.status = 503
    await refreshDueItems(Date.now() + 60_000)
    const putOff = Object.values(await items(organizationId)).filter(
      ({ isDocument, attempts }) => isDocument && attempts > 0
    )
    expect(putOff.length).toBeLessThanOrEqual(3)
  })

  it('goes on with the rest of a source whose place the memory fails several documents of in a row', async () => {
    const [ada, bob] = [await addLinear(), await addLinear()]
    const deals = linear.addTeam({
      id: 'deals',
      name: 'Deals',
      members: [ada.credentialId, bob.credentialId],
    })
    const failing = ['a', 'b', 'c', 'd', 'e'].map((title) =>
      linear.addIssue({ team: 'deals', title })
    )
    linear.addTeam({ id: 'other', name: 'Other', members: [ada.credentialId] })
    const other = linear.addIssue({ team: 'other', title: 'x', description: 'Version 1' })
    await list(ada, bob)
    await refresh()
    deals.members = [ada.credentialId]
    await list(bob, bob)
    /** The memory fails the first three of the team's issues, in the order a retag takes them. */
    const inOrder = await db
      .select({ externalId: assistantSourceItem.externalId })
      .from(assistantSourceItem)
      .where(eq(assistantSourceItem.parentExternalId, 'deals'))
      .orderBy(asc(assistantSourceItem.id))
    const poisoned = new Set(inOrder.slice(0, 3).map(({ externalId }) => externalId))
    expect(inOrder).toHaveLength(failing.length)
    memory.reject = (item) =>
      item.action === 'retag' && poisoned.has(item.externalId) ? 503 : undefined
    linear.change(other, { description: 'Version 2' })
    await db
      .update(assistantSourceItem)
      .set({
        refreshAt: sql`CASE WHEN ${assistantSourceItem.externalId} = 'deals'
          THEN ${new Date(0).toISOString()}::timestamp
          ELSE ${new Date(1000).toISOString()}::timestamp END`,
      })
      .where(sql`${assistantSourceItem.externalId} IN ('deals', ${other.id})`)
    await db
      .update(assistantSourceItem)
      .set({ version: 'changed' })
      .where(eq(assistantSourceItem.externalId, other.id))
    await refreshDueItems(Date.now() + 60_000)
    /** The team is put off rather than lead the next claim, and those issues are asked for alone. */
    const after = await items(organizationId)
    expect(after.deals.refreshAt?.getTime()).toBeGreaterThan(Date.now())
    for (const id of poisoned)
      expect(after[id].refreshAt?.getTime()).toBeLessThanOrEqual(Date.now())
    for (let run = 0; run < 2; run++) await refreshDueItems(Date.now() + 60_000)
    expect(memory.readableBy(ada.token)[other.id]).toContain('Version 2')
  })

  it("gives the rest of a team's issues their new access while the memory fails one of them", async () => {
    const [ada, bob] = [await addLinear(), await addLinear()]
    const deals = linear.addTeam({
      id: 'deals',
      name: 'Deals',
      members: [ada.credentialId, bob.credentialId],
    })
    const [first, ...rest] = ['a', 'b', 'c', 'd'].map((title) =>
      linear.addIssue({ team: 'deals', title })
    )
    await list(ada, bob)
    await refresh()
    expect(Object.keys(memory.readableBy(bob.token))).toHaveLength(4)
    deals.members = [ada.credentialId]
    await list(bob, bob)
    memory.reject = (item) =>
      item.action === 'retag' && item.externalId === first.id ? 503 : undefined
    await refresh()
    expect(Object.keys(memory.readableBy(bob.token))).toEqual([first.id])
    expect(Object.keys(memory.readableBy(ada.token)).sort()).toEqual(
      [first, ...rest].map(({ id }) => id).sort()
    )
  })

  it('gives a document up only after refusals of it in a row, whatever outages came before', async () => {
    const ada = await addLinear()
    linear.addTeam({ id: 'eng', name: 'Engineering' })
    const issue = linear.addIssue({ team: 'eng', title: 'Plan', description: 'Version 1' })
    await list(ada)
    await refresh()
    linear.change(issue, { description: 'Version 2' })
    await passInterval()
    /** Seven outages in a row, then Linear refuses the read itself. */
    await db
      .update(assistantSourceItem)
      .set({ attempts: 7 })
      .where(eq(assistantSourceItem.externalId, issue.id))
    linear.refuse = ({ body }) =>
      /issue\s*\(\s*id/.test(String(body.query))
        ? Response.json({ errors: [{ message: 'Bad request' }] }, { status: 400 })
        : undefined
    await refresh()
    expect((await items(organizationId))[issue.id].refreshAt?.getTime()).toBeLessThanOrEqual(
      Date.now() + 6 * HOUR_MS
    )
    /** The eighth refusal in a row gives it up. */
    await db
      .update(assistantSourceItem)
      .set({ refusals: 7, refreshAt: new Date(0) })
      .where(eq(assistantSourceItem.externalId, issue.id))
    await refresh()
    expect((await items(organizationId))[issue.id].refreshAt?.getTime()).toBeGreaterThan(
      Date.now() + 27 * DAY_MS
    )
  })

  it('waits out a provider outage however many tries it lasts, rather than give up on a document', async () => {
    const ada = await addLinear()
    linear.addTeam({ id: 'eng', name: 'Engineering' })
    const issue = linear.addIssue({ team: 'eng', title: 'Plan', description: 'Version 1' })
    await list(ada)
    await refresh()
    linear.change(issue, { description: 'Version 2' })
    await passInterval()
    /** One failure short of being given up on, Linear is down for it once more. */
    await db
      .update(assistantSourceItem)
      .set({ attempts: 7 })
      .where(eq(assistantSourceItem.externalId, issue.id))
    linear.refuse = ({ body }) =>
      /issue\s*\(\s*id/.test(String(body.query))
        ? Response.json({ message: 'Unavailable' }, { status: 503 })
        : undefined
    await refresh()
    linear.refuse = undefined
    const { refreshAt } = (await items(organizationId))[issue.id]
    expect(refreshAt?.getTime()).toBeLessThanOrEqual(Date.now() + 6 * HOUR_MS)
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 6 * HOUR_MS + 60_000 })
    try {
      await refresh()
    } finally {
      vi.useRealTimers()
    }
    expect(memory.readableBy(ada.token)[issue.id]).toContain('Version 2')
  })

  it('calls none but the tools its provider declares', async () => {
    const ada = await addLinear()
    linear.addTeam({ id: 'eng', name: 'Engineering' })
    linear.addIssue({ team: 'eng', title: 'Hello' })
    const declared = SOURCE_PROVIDERS.linear.tools
    Object.assign(SOURCE_PROVIDERS.linear, {
      tools: declared.filter((tool) => tool !== 'linear_list_comments'),
    })
    try {
      await list(ada)
      await refresh()
    } finally {
      Object.assign(SOURCE_PROVIDERS.linear, { tools: declared })
    }
    expect(providers.calls.filter(({ body }) => /comments\s*\(/.test(String(body.query)))).toEqual(
      []
    )
    expect(memory.documents.size).toBe(0)
  })

  it('leaves out Jira projects, issues and comments that only some may see', async () => {
    const ada = await bind(await addPerson(organizationId), 'jira')
    const issues: Array<{ key: string; summary: string; level?: string }> = [
      { key: 'OPS-1', summary: 'Rotate keys' },
      { key: 'OPS-2', summary: 'Salary review', level: 'Managers' },
    ]
    providers.on('api.atlassian.com', ({ url }) => {
      if (url.pathname.endsWith('accessible-resources'))
        return [
          {
            id: '11111111-1111-4111-8111-111111111111',
            url: 'https://acme.atlassian.net',
            scopes: ['read:jira-work'],
          },
        ]
      /** Ada administers HR without browsing it, which Jira's default listing does not tell apart. */
      if (url.pathname.endsWith('/project/search'))
        return {
          values: [
            { id: '10', key: 'OPS', name: 'Operations' },
            ...(url.searchParams.get('action') === 'browse'
              ? []
              : [{ id: '20', key: 'HR', name: 'People' }]),
          ],
          isLast: true,
        }
      if (url.pathname.endsWith('/comment'))
        return {
          total: 2,
          startAt: 0,
          maxResults: 50,
          comments: [
            {
              id: '1',
              body: text('Done in March'),
              author: { displayName: 'Ada' },
            },
            {
              id: '2',
              body: text('Budget is tight'),
              author: { displayName: 'Grace' },
              visibility: { type: 'role', value: 'Administrators' },
            },
          ],
        }
      const jql = url.searchParams.get('jql') ?? ''
      if (/project = 20\b/.test(jql)) return { isLast: true, issues: [] }
      const key = jql.match(/issuekey = "([^"]+)"/)?.[1]
      /** As Jira answers for an issue that is deleted, or that the caller cannot see. */
      if (key && !issues.some((issue) => issue.key === key))
        return Response.json(
          {
            errorMessages: [`An issue with key '${key}' does not exist for field 'issuekey'.`],
            warningMessages: [],
          },
          { status: 400 }
        )
      return {
        isLast: true,
        issues: issues
          .filter((issue) => !/level is EMPTY/i.test(jql) || !issue.level)
          .filter((issue) => !key || issue.key === key)
          .map((issue) => ({
            id: issue.key,
            key: issue.key,
            fields: {
              summary: issue.summary,
              description: text('Every quarter'),
              updated: '2026-01-02T03:04:05.000+0000',
              project: { id: '10', key: 'OPS', name: 'Operations' },
              status: { name: 'Done' },
            },
          })),
      }
    })
    await list(ada)
    await refresh()
    expect(memory.placesOf(ada.token)).toEqual(['Operations'])
    const documents = memory.readableBy(ada.token)
    expect(Object.keys(documents)).toEqual(['OPS-1'])
    expect(documents['OPS-1']).toContain('Every quarter')
    expect(documents['OPS-1']).toContain('Ada: Done in March')
    expect(JSON.stringify(memory.requests)).not.toMatch(/Salary|Budget/)
    expect(memory.saved('OPS-1')?.sourceUrl).toBe('https://acme.atlassian.net/browse/OPS-1')

    /** Restricted later, it goes, though the project's listing has no more to say about it. */
    issues[0].level = 'Managers'
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 15 * DAY_MS })
    try {
      await refresh()
    } finally {
      vi.useRealTimers()
    }
    expect(memory.documents.size).toBe(0)

    /** Deleted later, it goes too. */
    issues.push({ key: 'OPS-3', summary: 'Renew certificates' })
    await passInterval()
    await refresh()
    expect(Object.keys(memory.readableBy(ada.token))).toEqual(['OPS-3'])
    issues.pop()
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 15 * DAY_MS })
    try {
      await refresh()
    } finally {
      vi.useRealTimers()
    }
    expect(memory.documents.size).toBe(0)
  })

  it('takes GitHub issues and pull requests, and Linear issues, with what was said about them', async () => {
    const person = await addPerson(organizationId)
    const [github, linear] = [await bind(person, 'github'), await bind(person, 'linear')]
    const updated_at = '2026-01-02T03:04:05Z'
    const recent = new Date(Date.now() - 2 * DAY_MS).toISOString()
    const numbered = (number: number, kind: string, title: string) => ({
      number,
      title,
      state: 'closed',
      body: `About ${title}`,
      html_url: `https://github.com/Acme/app/${kind}/${number}`,
      updated_at: recent,
      created_at: updated_at,
    })
    const said = (body: string) => [
      {
        id: 1,
        body,
        user: { login: 'ada' },
        created_at: updated_at,
        html_url: '',
      },
    ]
    providers.on('api.github.com', ({ url: { pathname } }) => {
      if (pathname === '/user/repos') return [{ full_name: 'Acme/app', updated_at }]
      if (pathname === '/repos/Acme/app/issues')
        return [numbered(1, 'issues', 'Crash'), numbered(2, 'pull', 'Fix crash')]
      if (pathname.endsWith('/issues/1')) return numbered(1, 'issues', 'Crash')
      if (pathname.endsWith('/issues/2')) return numbered(2, 'pull', 'Fix crash')
      if (pathname.endsWith('/issues/1/comments')) return said('Seen twice')
      if (pathname.endsWith('/pulls/2/comments')) return said('Nit: rename')
      return []
    })
    const issue = {
      id: 'a0000000-0000-4000-8000-000000000001',
      identifier: 'ENG-7',
      title: 'Slow start',
      description: 'Takes a minute',
      url: 'https://linear.app/acme/issue/ENG-7/slow-start',
      updatedAt: recent,
      state: { id: 's', name: 'In Progress', type: 'started' },
      team: { id: 'team-1', name: 'Engineering' },
      labels: { nodes: [] },
    }
    const last = { hasNextPage: false, endCursor: null }
    providers.on('api.linear.app', ({ body }) => {
      const query = String(body.query)
      if (/comments\s*\(/.test(query)) {
        const comment = {
          id: 'c',
          body: 'Cache is cold',
          user: { id: 'u', name: 'Grace' },
        }
        return {
          data: { issue: { comments: { nodes: [comment], pageInfo: last } } },
        }
      }
      if (/issue\s*\(\s*id/.test(query)) return { data: { issue } }
      if (/issues\s*\(/.test(query)) return { data: { issues: { nodes: [issue], pageInfo: last } } }
      return {
        data: {
          teams: {
            nodes: [{ id: 'team-1', name: 'Engineering', key: 'ENG' }],
            pageInfo: last,
          },
        },
      }
    })
    await list(github, linear)
    await refresh()
    expect(memory.saved('Acme/app#1')).toMatchObject({
      type: 'issue',
      sourceUrl: 'https://github.com/Acme/app/issues/1',
      place: { type: 'repository', externalId: 'Acme/app' },
      content: expect.stringMatching(/About Crash[\s\S]*ada: Seen twice/),
    })
    expect(memory.saved('Acme/app#2')).toMatchObject({
      type: 'pull-request',
      content: expect.stringMatching(/About Fix crash[\s\S]*ada: Nit: rename/),
    })
    expect(memory.saved(issue.id)).toMatchObject({
      title: 'ENG-7 Slow start',
      sourceUrl: issue.url,
      place: { type: 'team', externalId: 'team-1' },
      content: expect.stringMatching(/In Progress[\s\S]*Takes a minute[\s\S]*Grace: Cache is cold/),
    })
  })

  it('takes away a Linear issue that was deleted, though Linear still answers for it from its trash', async () => {
    const ada = await addLinear()
    linear.addTeam({ id: 'eng', name: 'Engineering' })
    const issue = linear.addIssue({ team: 'eng', title: 'Plan' })
    await list(ada)
    await refresh()
    expect(Object.keys(memory.readableBy(ada.token))).toEqual([issue.id])
    linear.change(issue, { trashed: true })
    await makeItemReadAgain((await items(organizationId))[issue.id].id)
    await refresh()
    expect(memory.readableBy(ada.token)).toEqual({})
  })

  it('reads a Confluence page again within four weeks, so a copy the memory lost comes back', async () => {
    const ada = await addConfluence()
    confluence.add({ id: 'plans', readers: [ada.credentialId] })
    await list(ada)
    await refresh()
    memory.documents.clear()
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 28 * DAY_MS + 60_000 })
    try {
      await refresh()
    } finally {
      vi.useRealTimers()
    }
    expect(Object.keys(memory.readableBy(ada.token))).toEqual(['plans'])
  })

  it('starts a listing over once the page it saved is refused', async () => {
    const ada = await addLinear()
    linear.addTeam({ id: 'eng', name: 'Engineering' })
    await list(ada)
    await refresh()
    const issue = linear.addIssue({ team: 'eng', title: 'New' })
    /** A listing stopped part way, at a page Linear no longer takes. */
    await db
      .update(assistantSourceItem)
      .set({
        refreshAt: new Date(0),
        progress: sql`jsonb_set(${assistantSourceItem.progress} - 'nextAt', '{run}',
          ${JSON.stringify({ startedAt: new Date().toISOString(), cursor: 'dead' })}::jsonb)`,
      })
      .where(eq(assistantSourceItem.externalId, 'eng'))
    linear.refuse = ({ body }) =>
      JSON.stringify(body.variables ?? {}).includes('"dead"')
        ? Response.json({ errors: [{ message: 'Invalid cursor' }] }, { status: 400 })
        : undefined
    await refresh()
    await refresh()
    expect(Object.keys(memory.readableBy(ada.token))).toEqual([issue.id])
  })

  it('keeps the page a listing saved while its provider is only down', async () => {
    const ada = await addLinear()
    linear.addTeam({ id: 'eng', name: 'Engineering' })
    await list(ada)
    await refresh()
    const run = { startedAt: new Date().toISOString(), cursor: 'next' }
    await db
      .update(assistantSourceItem)
      .set({
        refreshAt: new Date(0),
        progress: sql`jsonb_set(${assistantSourceItem.progress} - 'nextAt', '{run}',
          ${JSON.stringify(run)}::jsonb)`,
      })
      .where(eq(assistantSourceItem.externalId, 'eng'))
    linear.refuse = ({ body }) =>
      JSON.stringify(body.variables ?? {}).includes('"next"')
        ? Response.json({ message: 'Unavailable' }, { status: 503 })
        : undefined
    await refreshDueItems(Date.now() + 60_000)
    expect((await items(organizationId)).eng.progress?.run).toEqual(run)
  })

  it('starts a Jira listing over when it is taken up again later than its window allows', async () => {
    const ada = await bind(await addPerson(organizationId), 'jira')
    const now = Date.now()
    /** Changed after the last listing began, but before this one stopped part way. */
    const updated = now - 55 * 60_000
    const shown = (key: string) => ({
      id: key,
      key,
      fields: {
        summary: key,
        description: text('Every quarter'),
        updated: new Date(updated).toISOString().replace('Z', '+0000'),
        project: { id: '10', key: 'OPS', name: 'Operations' },
        status: { name: 'Done' },
      },
    })
    providers.on('api.atlassian.com', ({ url }) => {
      if (url.pathname.endsWith('accessible-resources'))
        return [
          {
            id: '11111111-1111-4111-8111-111111111111',
            url: 'https://acme.atlassian.net',
            scopes: ['read:jira-work'],
          },
        ]
      if (url.pathname.endsWith('/project/search'))
        return { values: [{ id: '10', key: 'OPS', name: 'Operations' }], isLast: true }
      if (url.pathname.endsWith('/comment'))
        return { total: 0, startAt: 0, maxResults: 50, comments: [] }
      const jql = url.searchParams.get('jql') ?? ''
      const key = jql.match(/issuekey = "([^"]+)"/)?.[1]
      if (key) return { isLast: true, issues: [shown(key)] }
      /** As Jira does, minutes ago are counted from when the page is asked for. */
      const minutes = Number(jql.match(/updated >= "-(\d+)m"/)?.[1] ?? 0)
      return {
        isLast: true,
        issues: updated >= Date.now() - minutes * 60_000 ? [shown('OPS-7')] : [],
      }
    })
    await list(ada)
    /** The last listing began an hour ago; this one began half an hour ago, and stopped part way. */
    await db
      .update(assistantSourceItem)
      .set({
        refreshAt: new Date(0),
        progress: {
          since: new Date(now - 60 * 60_000).toISOString(),
          run: { startedAt: new Date(now - 30 * 60_000).toISOString(), cursor: 'page-2' },
        },
      })
      .where(eq(assistantSourceItem.externalId, '10'))
    await refresh()
    expect(Object.keys(memory.readableBy(ada.token))).toEqual(['OPS-7'])
  })

  it('asks Jira the same query for every page of a listing, however long it runs', async () => {
    const ada = await bind(await addPerson(organizationId), 'jira')
    /** As Jira does, a page token is good only for the query it was given with. */
    const tokens = new Map<string, string>()
    const issue = (key: string) => ({
      id: key,
      key,
      fields: {
        summary: key,
        description: text('Every quarter'),
        updated: '2026-01-02T03:04:05.000+0000',
        project: { id: '10', key: 'OPS', name: 'Operations' },
        status: { name: 'Done' },
      },
    })
    providers.on('api.atlassian.com', ({ url }) => {
      if (url.pathname.endsWith('accessible-resources'))
        return [
          {
            id: '11111111-1111-4111-8111-111111111111',
            url: 'https://acme.atlassian.net',
            scopes: ['read:jira-work'],
          },
        ]
      if (url.pathname.endsWith('/project/search'))
        return { values: [{ id: '10', key: 'OPS', name: 'Operations' }], isLast: true }
      if (url.pathname.endsWith('/comment'))
        return { total: 0, startAt: 0, maxResults: 50, comments: [] }
      const jql = url.searchParams.get('jql') ?? ''
      const key = jql.match(/issuekey = "([^"]+)"/)?.[1]
      if (key) return { isLast: true, issues: [issue(key)] }
      const token = url.searchParams.get('nextPageToken')
      if (!token) {
        tokens.set('page-2', jql)
        /** The next page is asked for a few minutes later. */
        vi.setSystemTime(Date.now() + 3 * 60_000)
        return { issues: [issue('OPS-1')], nextPageToken: 'page-2' }
      }
      if (tokens.get(token) !== jql)
        return Response.json(
          { errorMessages: ['The provided next page token is invalid or expired.'] },
          { status: 400 }
        )
      return { isLast: true, issues: [issue('OPS-2')] }
    })
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() })
    try {
      await list(ada)
      await refreshDueItems(Date.now() + 30 * 60_000)
    } finally {
      vi.useRealTimers()
    }
    expect(Object.keys(memory.readableBy(ada.token)).sort()).toEqual(['OPS-1', 'OPS-2'])
  })

  it('gives an issue that moved to another team the access of that team', async () => {
    const [ada, bob] = [
      await bind(await addPerson(organizationId), 'linear'),
      await bind(await addPerson(organizationId), 'linear'),
    ]
    const teams: Record<string, string[]> = {
      'team-1': [ada.credentialId, bob.credentialId],
      'team-2': [ada.credentialId],
    }
    const issue = {
      id: 'a0000000-0000-4000-8000-000000000002',
      identifier: 'ENG-8',
      title: 'Move me',
      description: 'Somewhere else',
      url: 'https://linear.app/acme/issue/ENG-8/move-me',
      updatedAt: new Date(Date.now() - 3 * DAY_MS).toISOString(),
      state: { id: 's', name: 'Todo', type: 'unstarted' },
      team: { id: 'team-1', name: 'Engineering' },
      labels: { nodes: [] },
    }
    const last = { hasNextPage: false, endCursor: null }
    providers.on('api.linear.app', ({ body, token }) => {
      const query = String(body.query)
      const mine = Object.keys(teams).filter((id) => teams[id].includes(token))
      if (/comments\s*\(/.test(query))
        return { data: { issue: { comments: { nodes: [], pageInfo: last } } } }
      if (/issue\s*\(\s*id/.test(query))
        return mine.includes(issue.team.id)
          ? { data: { issue } }
          : { errors: [{ message: 'Entity not found: Issue' }] }
      if (/issues\s*\(/.test(query)) {
        const isThere = JSON.stringify(body).includes(`"${issue.team.id}"`)
        return {
          data: { issues: { nodes: isThere ? [issue] : [], pageInfo: last } },
        }
      }
      return {
        data: {
          teams: {
            nodes: mine.map((id) => ({ id, name: id, key: id })),
            pageInfo: last,
          },
        },
      }
    })
    await list(ada, bob)
    await refresh()
    expect(Object.keys(memory.readableBy(bob.token))).toEqual([issue.id])

    issue.team = { id: 'team-2', name: 'Platform' }
    issue.updatedAt = new Date(Date.now() - DAY_MS).toISOString()
    /** It is read again before the team it moved to is listed. */
    await db
      .update(assistantSourceItem)
      .set({ refreshAt: new Date(0), version: 'moved' })
      .where(eq(assistantSourceItem.externalId, issue.id))
    await refresh()
    expect(memory.readableBy(bob.token)).toEqual({})
    expect(Object.keys(memory.readableBy(ada.token))).toEqual([issue.id])
  })

  const text = (value: string) => ({
    type: 'doc',
    version: 1,
    content: [{ type: 'paragraph', content: [{ type: 'text', text: value }] }],
  })
})

describe('a source that keeps only its places', () => {
  it('lists the Slack channels each person can see, and never reads or keeps what is said in them', async () => {
    const [ada, grace] = [await addSlack(), await addSlack()]
    const said = [{ ts: slackTime(3 * DAY_MS), user: 'U1', text: 'Lunch?' }]
    slack.add({
      id: 'C1',
      name: 'general',
      topic: 'Lunch plans',
      messages: said,
    })
    slack.add({
      id: 'G1',
      name: 'deals',
      members: [ada.credentialId],
      messages: said,
    })
    slack.add({
      id: 'D1',
      name: 'direct',
      isDirect: true,
      messages: [{ ts: slackTime(DAY_MS), user: 'U1', text: 'Between us' }],
    })
    await list(ada, grace)
    await passInterval()
    await refresh()
    expect(memory.placesOf(ada.token)).toEqual(['#deals', '#general'])
    expect(memory.placesOf(grace.token)).toEqual(['#general'])
    expect([...memory.places.values()].find(({ name }) => name === '#general')?.meta).toEqual({
      topic: 'Lunch plans',
    })
    const sent = memory.requests.flatMap(({ items }) => items.map(({ action }) => action))
    expect(new Set(sent)).toEqual(new Set(['observe', 'fresh']))
    expect(
      providers.count('conversations.history') + providers.count('conversations.replies')
    ).toBe(0)
    expect(JSON.stringify(memory.requests)).not.toMatch(/Lunch\?|Between us/)
  })

  it('lists the shared drives and folders each person can see in Drive, and never reads a file', async () => {
    const [ada, grace] = [await addDrive(), await addDrive()]
    drive.drives.push({
      id: 'drive-1',
      name: 'Finance',
      members: [ada.credentialId],
    })
    drive.addFolder({
      id: 'plans',
      name: 'Plans',
      readers: [ada.credentialId, grace.credentialId],
    })
    drive.addFolder({
      id: 'budget',
      name: 'Budget',
      readers: [ada.credentialId],
      parents: ['drive-1'],
      driveId: 'drive-1',
    })
    drive.add({
      id: 'notes',
      readers: [ada.credentialId, grace.credentialId],
      parents: ['plans'],
      text: 'Secret plan',
    })
    await list(ada, grace)
    await passInterval()
    await refresh()
    expect(memory.placesOf(ada.token)).toEqual(['Budget', 'Finance', 'Plans'])
    expect(memory.placesOf(grace.token)).toEqual(['Plans'])
    expect((await items(organizationId)).budget).toMatchObject({
      parentType: 'drive',
      parentExternalId: 'drive-1',
    })
    expect(memory.documents.size).toBe(0)
    expect(await items(organizationId)).not.toHaveProperty('notes')
    expect(providers.calls.filter(({ url }) => url.pathname.includes('/files/'))).toEqual([])
    expect(JSON.stringify(memory.requests)).not.toContain('Secret plan')
  })

  it('lets go of documents on record for a source the memory keeps only the places of, telling it nothing', async () => {
    const ada = await addSlack()
    slack.add({ id: 'C1', name: 'general' })
    await list(ada)
    await db.insert(assistantSourceItem).values({
      id: generateId(),
      organizationId,
      provider: 'slack',
      tenant: 'T1',
      type: 'thread',
      externalId: 'C1:1',
      parentType: 'channel',
      parentExternalId: 'C1',
      name: 'C1:1',
      version: '2',
      isDocument: true,
      refreshAt: new Date(0),
      deliveredVersion: '1',
      deliveredParts: 1,
    })
    memory.requests = []
    await refresh()
    expect(memory.requests).toEqual([])
    expect((await items(organizationId))['C1:1']).toMatchObject({
      status: 'gone',
      refreshAt: null,
    })
  })

  it('tells the memory of an account that can see no places at all', async () => {
    const ada = await addDrive()
    await list(ada)
    expect(memory.requests.flatMap(({ items }) => items)).toContainEqual(
      expect.objectContaining({
        action: 'observe',
        account: ada.token,
        nodes: [],
      })
    )
  })

  it('sends the memory nothing more, and lets go of its own record, once a source keeps only places', async () => {
    const ada = await addLinear()
    linear.addTeam({ id: 'eng', name: 'Engineering' })
    const issue = linear.addIssue({ team: 'eng', title: 'Hello' })
    await list(ada)
    await refresh()
    expect(Object.keys(memory.readableBy(ada.token))).toEqual([issue.id])
    memory.requests = []
    const reads = linear.readsBy.length
    Object.assign(SOURCE_PROVIDERS.linear, { storage: 'topology' })
    try {
      linear.change(issue, { title: 'Hello again' })
      await passInterval()
      await db
        .update(assistantSourceItem)
        .set({ version: 'changed', refreshAt: new Date(0) })
        .where(eq(assistantSourceItem.isDocument, true))
      await refresh()
    } finally {
      Object.assign(SOURCE_PROVIDERS.linear, { storage: 'content' })
    }
    /** The memory is told nothing of its documents, which it lets go of itself, and none is read. */
    expect(memory.requests.flatMap(({ items }) => items)).toEqual([])
    expect(linear.readsBy).toHaveLength(reads)
    expect((await items(organizationId))[issue.id]).toMatchObject({
      status: 'gone',
    })
  })
})

describe('places', () => {
  it('are named, described and kept without the secrets pasted into them', async () => {
    const ada = await addSlack()
    slack.add({
      id: 'C1',
      name: 'general',
      topic: 'Deploys: DEPLOY_TOKEN=hunter2',
    })
    await list(ada)
    const [place] = memory.places.values()
    expect(place.meta).toEqual({ topic: 'Deploys: DEPLOY_TOKEN=[REDACTED]' })
    expect(JSON.stringify(await db.select().from(assistantSourceItem))).not.toContain('hunter2')
  })

  it('carry a Confluence space description as Confluence gives it', async () => {
    const ada = await addConfluence()
    confluence.spaces = [
      {
        id: '5',
        key: 'HR',
        name: 'HR',
        description: { plain: { value: 'People team', representation: 'plain' } },
      },
    ]
    await list(ada)
    expect([...memory.places.values()].map(({ meta }) => meta)).toEqual([
      { description: 'People team' },
    ])
  })

  it('carry a place that is renamed or described anew at the next listing, as nothing reads it', async () => {
    const ada = await addLinear()
    const team = linear.addTeam({ id: 'eng', name: 'Engineering', description: 'Builds things' })
    await list(ada)
    team.name = 'Platform'
    team.description = 'Runs things'
    await list(ada)
    expect([...memory.places.values()].map(({ name, meta }) => ({ name, meta }))).toEqual([
      { name: 'Platform', meta: { description: 'Runs things' } },
    ])
  })

  it('save a document that comes back unchanged after it went', async () => {
    const ada = await addConfluence()
    const page = confluence.add({ id: 'plan', readers: [ada.credentialId] })
    await list(ada)
    await refresh()
    expect(Object.keys(memory.readableBy(ada.token))).toEqual(['plan'])
    page.readers = []
    await list(ada)
    await refresh()
    expect(memory.readableBy(ada.token)).toEqual({})
    page.readers = [ada.credentialId]
    await list(ada)
    await refresh()
    expect(Object.keys(memory.readableBy(ada.token))).toEqual(['plan'])
  })

  it('start listings for every account with an allowance of its own, and a few per shared one', async () => {
    for (let n = 0; n < 12; n++) {
      await bind(await addPerson(organizationId), 'google-drive')
      await bind(await addPerson(organizationId), 'slack')
    }
    await db
      .update(assistantSourceAccount)
      .set({ nextSyncAt: new Date(0) })
      .where(eq(assistantSourceAccount.organizationId, organizationId))
    const due = await listDueAccounts(500, 10)
    const rows = await db
      .select()
      .from(assistantSourceAccount)
      .where(eq(assistantSourceAccount.organizationId, organizationId))
    const providerOf = new Map(rows.map((row) => [row.id, row.provider]))
    const count = (provider: string) =>
      due.filter(({ id }) => providerOf.get(id) === provider).length
    expect([count('google-drive'), count('slack')]).toEqual([12, 10])
  })
})

describe('delivering to the memory service', () => {
  const bySize = async (length: number) => {
    const ada = await addConfluence()
    const file = confluence.add({
      id: 'doc',
      readers: [ada.credentialId],
      text: 'x'.repeat(length),
    })
    await list(ada)
    await refresh()
    return { ada, file, id: file.id }
  }
  /** Has the document read again, as if it had changed. */
  const readAgain = async () => {
    await db
      .update(assistantSourceItem)
      .set({ version: 'changed', refreshAt: new Date(0) })
      .where(eq(assistantSourceItem.isDocument, true))
    await refresh()
  }

  const twoPages = async () => {
    const [ada, bob] = [await addConfluence(), await addConfluence()]
    const pages = ['x', 'y'].map((id) => confluence.add({ id, readers: [ada.credentialId] }))
    await list(ada, bob)
    await refresh()
    return { ada, bob, pages }
  }

  it('stops asking once one connection is told to wait, where everyone shares that allowance', async () => {
    const people = await Promise.all(
      [1, 2, 3, 4, 5].map(async () => bind(await addPerson(organizationId), 'jira'))
    )
    let isBusy = false
    const asksForOne = ({ url }: { url: URL }) => /issuekey/.test(url.searchParams.get('jql') ?? '')
    providers.on('api.atlassian.com', (request) => {
      const { url } = request
      if (url.pathname.endsWith('accessible-resources'))
        return [
          {
            id: '11111111-1111-4111-8111-111111111111',
            url: 'https://acme.atlassian.net',
            scopes: ['read:jira-work'],
          },
        ]
      if (url.pathname.endsWith('/project/search'))
        return {
          values: [{ id: '10', key: 'OPS', name: 'Operations' }],
          isLast: true,
          total: 1,
        }
      if (url.pathname.endsWith('/comment'))
        return { total: 0, startAt: 0, maxResults: 50, comments: [] }
      if (isBusy && asksForOne(request))
        return Response.json(
          { errorMessages: ['Rate limit exceeded'] },
          { status: 429, headers: { 'Retry-After': '60' } }
        )
      return {
        isLast: true,
        issues: [
          {
            id: 'OPS-1',
            key: 'OPS-1',
            fields: {
              summary: 'Rotate keys',
              description: {
                type: 'doc',
                version: 1,
                content: [
                  {
                    type: 'paragraph',
                    content: [{ type: 'text', text: 'Every quarter' }],
                  },
                ],
              },
              updated: '2026-01-02T03:04:05.000+0000',
              project: { id: '10', key: 'OPS', name: 'Operations' },
              status: { name: 'Done' },
            },
          },
        ],
      }
    })
    await list(...people)
    await refresh()
    expect(Object.keys(memory.readableBy(people[0].token))).toEqual(['OPS-1'])
    await db
      .update(assistantSourceItem)
      .set({ version: 'changed', refreshAt: new Date(0) })
      .where(eq(assistantSourceItem.isDocument, true))
    isBusy = true
    const before = providers.calls.filter(asksForOne).length
    await refresh()
    expect(providers.calls.filter(asksForOne).length - before).toBe(1)
  })

  it('takes nobody off a document when reading it fails for a reason of its own', async () => {
    const { ada, bob, pages } = await twoPages()
    for (const page of pages) page.readers.push(bob.credentialId)
    await list(bob)
    await refresh()
    confluence.change(pages[0], 'Changed')
    await list(ada)
    const read = vi
      .spyOn(SOURCE_PROVIDERS.confluence, 'read')
      .mockRejectedValueOnce(new Error('Connection reset'))
    try {
      await refresh()
      await refresh()
    } finally {
      read.mockRestore()
    }
    for (const { token } of [ada, bob])
      expect(Object.keys(memory.readableBy(token))).toEqual(['x', 'y'])
  })

  it('passes on the rest of what changed when one document cannot be given its new access', async () => {
    const { ada, bob, pages } = await twoPages()
    for (const page of pages) page.readers.push(bob.credentialId)
    memory.reject = (item) => (item.action === 'retag' && item.externalId === 'x' ? 413 : undefined)
    await list(bob)
    /** It leads every claim, as one that fails over and over would. */
    await db
      .update(assistantSourceItem)
      .set({ refreshAt: new Date(0) })
      .where(eq(assistantSourceItem.externalId, 'x'))
    await refresh()
    expect(Object.keys(memory.readableBy(bob.token))).toEqual(['y'])
    expect(Object.keys(memory.readableBy(ada.token))).toEqual(['x', 'y'])
  })

  it('takes a document away rather than leave it open to more than may see it', async () => {
    const { ada, bob, pages } = await twoPages()
    for (const page of pages) page.readers.push(bob.credentialId)
    await list(bob)
    await refresh()
    expect(Object.keys(memory.readableBy(bob.token))).toEqual(['x', 'y'])
    pages[0].readers = [ada.credentialId]
    memory.refuse = (item) => item.action === 'retag'
    await list(bob)
    await refresh()
    expect(Object.keys(memory.readableBy(bob.token))).toEqual(['y'])
    expect(Object.keys(memory.readableBy(ada.token))).toEqual(['x', 'y'])
  })

  it('sends a long document in parts, and drops the parts a shorter one no longer has', async () => {
    const { ada, file, id } = await bySize(250_000)
    const [held] = memory.documents.values()
    expect([...held.parts.keys()]).toEqual([id, `${id}#2`, `${id}#3`])
    expect(memory.readableBy(ada.token)[id].match(/x/g)).toHaveLength(250_000)

    file.text = 'Short now'
    await readAgain()
    expect(memory.readableBy(ada.token)[id]).toBe('Short now')
    expect([...(memory.documents.values().next().value?.parts.keys() ?? [])]).toEqual([id])
  })

  it('fits a request with what holds its items, not only the items', async () => {
    const observedAt = new Date().toISOString()
    const save = (content: string): SourceItem => ({
      itemId: 'p:1',
      action: 'save',
      provider: 'confluence',
      tenant: 't',
      type: 'page',
      externalId: 'p',
      version: '1',
      observedAt,
      title: 'Plan',
      content,
      open: false,
      access: ['s:atlassian:-:a'],
    })
    /** Two items whose sizes alone come just short of what a request may be. */
    const each = 999_999 - Buffer.byteLength(JSON.stringify(save('')), 'utf8')
    const requests = inRequests([save('x'.repeat(each)), save('x'.repeat(each))])
    expect(requests).toHaveLength(2)
    for (const request of requests)
      expect(
        Buffer.byteLength(JSON.stringify({ organizationId, items: request }), 'utf8')
      ).toBeLessThanOrEqual(2_000_000)
  })

  it('saves a long document in requests that each fit once encoded', async () => {
    const ada = await addConfluence()
    /** Each euro sign takes three bytes, so its parts take three times their length. */
    confluence.add({ id: 'big', readers: [ada.credentialId], text: '€'.repeat(900_000) })
    await list(ada)
    await refresh()
    const carrying = memory.requests.filter(({ items }) =>
      items.some((item) => item.action === 'save')
    )
    for (const request of carrying)
      expect(Buffer.byteLength(JSON.stringify(request), 'utf8')).toBeLessThanOrEqual(2_000_000)
    expect(carrying.length).toBeGreaterThan(1)
    expect(memory.readableBy(ada.token).big).toHaveLength(900_000)
  })

  it('saves a document again when the service turns out not to hold it', async () => {
    const { ada, file, id } = await bySize(10)
    const grace = await addConfluence()
    file.readers = [ada.credentialId, grace.credentialId]
    memory.documents.clear()
    /** What it says now, which only reading it again finds. */
    file.text = 'Said again'
    await list(grace)
    await refresh()
    await refresh()
    expect(Object.keys(memory.readableBy(grace.token))).toEqual([id])
    expect(memory.readableBy(grace.token)[id]).toBe('Said again')
  })

  it('does not bring back by a late save what a newer one replaced, and reads it again', async () => {
    const { ada, file, id } = await bySize(10)
    const [key] = memory.documents.keys()
    memory.latest.set(key, new Date(Date.now() + HOUR_MS).toISOString())
    file.text = 'Late'
    await readAgain()
    expect(memory.readableBy(ada.token)[id]).not.toContain('Late')
    /** A save the memory took as out of date is not counted as delivered. */
    memory.latest.set(key, new Date(0).toISOString())
    expect(await refresh()).toBe(1)
    expect(memory.readableBy(ada.token)[id]).toContain('Late')
  })

  it('has Jira and Confluence draw on the one allowance Atlassian gives the app', async () => {
    for (const [key, toolId] of [
      ['jira', 'jira_list_projects'],
      ['confluence', 'confluence_list_spaces'],
    ] as const) {
      const person = await addPerson(organizationId)
      const { credentialId, token } = await bind(person, key)
      const session = await openSourceSession(SOURCE_PROVIDERS[key], {
        organizationId,
        userId: person.userId,
        credentialId,
        accountToken: token,
      })
      await session
        .call(toolId, { domain: 'acme.atlassian.net' }, 'acme.atlassian.net')
        .catch(() => {})
    }
    const app = capacity.leases.filter(({ providerId }) => providerId.includes('atlassian'))
    expect(app).toHaveLength(2)
    expect(new Set(app.map(({ providerId, scope }) => `${providerId}/${scope}`)).size).toBe(1)
  })

  it('keeps trying to take away what the memory refused to', async () => {
    const ada = await addConfluence()
    const page = confluence.add({ id: 'plans', readers: [ada.credentialId] })
    confluence.add({ id: 'other', readers: [ada.credentialId] })
    await list(ada)
    await refresh()
    page.readers = []
    memory.refuse = ({ action }) => action === 'remove'
    await list(ada)
    await refresh()
    expect(Object.keys(memory.readableBy(ada.token))).toEqual(['other', 'plans'])
    memory.refuse = undefined
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 61 * 60_000 })
    try {
      await refresh()
    } finally {
      vi.useRealTimers()
    }
    expect(Object.keys(memory.readableBy(ada.token))).toEqual(['other'])
  })

  it('reads no more of a document whose save and removal the memory both refuse', async () => {
    const ada = await addLinear()
    linear.addTeam({ id: 'eng', name: 'Engineering' })
    linear.addIssue({ team: 'eng', title: 'Hello' })
    await list(ada)
    memory.refuse = ({ action }) => ['save', 'remove', 'retag'].includes(action)
    const reads = linear.readsBy.length
    await refreshDueItems(Date.now() + 5_000)
    expect(linear.readsBy.length - reads).toBe(1)
    /** Its parts stay on record, to be taken away when the memory lets them. */
    const [document] = await db
      .select()
      .from(assistantSourceItem)
      .where(eq(assistantSourceItem.isDocument, true))
    expect(document.deliveredParts).toBe(1)
  })

  it('holds everything of a source that the provider asked to wait', async () => {
    const ada = await addConfluence()
    for (const id of ['x', 'y']) confluence.add({ id, readers: [ada.credentialId] })
    await list(ada)
    confluence.refuse = ({ url }) =>
      /\/pages\/[xy]$/.test(url.pathname)
        ? Response.json(
            { message: 'Rate limited' },
            { status: 429, headers: { 'Retry-After': '120' } }
          )
        : undefined
    await refreshDueItems(Date.now() + 60_000)
    const documents = await db
      .select()
      .from(assistantSourceItem)
      .where(eq(assistantSourceItem.isDocument, true))
    expect(documents).toHaveLength(2)
    for (const { refreshAt } of documents)
      expect(refreshAt?.getTime()).toBeGreaterThan(Date.now() + 100_000)
  })

  it('waits to be reconnected when the provider refuses it for a scope it lacks', async () => {
    const ada = await addDrive()
    drive.addFolder({ id: 'f', readers: [ada.credentialId] })
    /** One refusal short of what a connection is given before it waits to be reconnected. */
    await db
      .update(assistantSourceAccount)
      .set({ failureCount: 2 })
      .where(eq(assistantSourceAccount.id, ada.accountId))
    drive.refuse = () =>
      Response.json(
        {
          error: {
            code: 403,
            message: 'Request had insufficient authentication scopes.',
            status: 'PERMISSION_DENIED',
          },
        },
        { status: 403 }
      )
    await list(ada)
    drive.refuse = undefined
    const [row] = await db
      .select()
      .from(assistantSourceAccount)
      .where(eq(assistantSourceAccount.id, ada.accountId))
    expect(row.status).toBe('paused')
  })

  it('links a Confluence page at its own address', async () => {
    const ada = await addConfluence()
    confluence.add({ id: 'plans', readers: [ada.credentialId] })
    await list(ada)
    await refresh()
    expect(memory.saved('plans')?.sourceUrl).toBe(
      'https://acme.atlassian.net/wiki/spaces/HR/pages/plans'
    )
  })

  it('takes a removed reader off a changed document while the memory takes no documents', async () => {
    const [ada, grace] = [await addConfluence(), await addConfluence()]
    const page = confluence.add({ id: 'plans', readers: [ada.credentialId, grace.credentialId] })
    confluence.add({ id: 'other', readers: [grace.credentialId] })
    await list(ada, grace)
    await refresh()
    expect(Object.keys(memory.readableBy(grace.token)).sort()).toEqual(['other', 'plans'])
    page.readers = [ada.credentialId]
    confluence.change(page, 'Changed')
    memory.isOff = true
    await list(grace, ada)
    await refresh()
    expect(Object.keys(memory.readableBy(grace.token))).toEqual(['other'])
    /** Nobody is shown the old copy of what changed, which is saved anew once documents are on. */
    expect(memory.readableBy(ada.token)).toEqual({})
  })

  it('sends again what the memory left out of its answer', async () => {
    const ada = await addLinear()
    linear.addTeam({ id: 'eng', name: 'Engineering' })
    const issue = linear.addIssue({ team: 'eng', title: 'Hello' })
    await list(ada)
    memory.omit = ({ action }) => action === 'save'
    await refresh()
    memory.omit = undefined
    expect(memory.documents.size).toBe(0)
    await refresh()
    expect(Object.keys(memory.readableBy(ada.token))).toEqual([issue.id])
  })

  it('loses nothing while the service is down or has documents off', async () => {
    const ada = await addLinear()
    linear.addTeam({ id: 'eng', name: 'Engineering' })
    linear.addIssue({ team: 'eng', title: 'Hello' })
    memory.status = 503
    await list(ada)
    await refresh()
    memory.status = 200
    memory.isOff = true
    await refresh()
    expect(memory.documents.size).toBe(0)
    memory.isOff = false
    /** Reading waited an hour once documents were off. */
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 61 * 60_000 })
    try {
      await refresh()
      await deliverEvents()
    } finally {
      vi.useRealTimers()
    }
    expect(Object.values(memory.readableBy(ada.token))).toEqual([expect.stringContaining('Hello')])
    expect(memory.placesOf(ada.token)).toEqual(['Engineering'])
  })

  it('takes access away while documents are off, however many are waiting to be read', async () => {
    const [ada, bob] = [await addConfluence(), await addConfluence()]
    const pages = Array.from({ length: 42 }, (_, n) =>
      confluence.add({
        id: `p${n}`,
        readers: [ada.credentialId, bob.credentialId],
      })
    )
    await list(ada, bob)
    await refresh()
    expect(Object.keys(memory.readableBy(bob.token))).toHaveLength(42)
    /** More changed than one claim holds, all ahead of the one that only lost a reader. */
    for (const page of pages.slice(0, 41)) confluence.change(page, 'Changed')
    pages[41].readers = [ada.credentialId]
    await list(ada, bob)
    await db
      .update(assistantSourceItem)
      .set({
        refreshAt: sql`CASE WHEN ${assistantSourceItem.externalId} = 'p41'
        THEN ${new Date(1000).toISOString()}::timestamp ELSE ${new Date(0).toISOString()}::timestamp END`,
      })
      .where(eq(assistantSourceItem.isDocument, true))
    memory.isOff = true
    await refresh()
    expect(Object.keys(memory.readableBy(bob.token))).not.toContain('p41')
    expect(Object.keys(memory.readableBy(ada.token))).toContain('p41')
  })
})

describe('provider limits', () => {
  const busy = () =>
    Response.json(
      { ok: false, error: 'ratelimited' },
      { status: 429, headers: { 'Retry-After': '120' } }
    )

  it('are kept for each workspace, and a refusal leaves it alone for as long as it asked', async () => {
    const ada = await addSlack()
    const grace = await bind(await addPerson(organizationId), 'slack', 'T2')
    for (const id of ['C1', 'C2', 'C3']) slack.add({ id, name: id })
    await list(ada, grace)
    capacity.leases = []
    slack.refuse = ({ url, token }) =>
      token === ada.credentialId && url.pathname.endsWith('list') ? busy() : undefined
    await list(ada, grace)
    const leases = capacity.leases.filter(({ providerId }) => providerId === 'source-slack-list')
    expect(leases.map(({ outcome }) => outcome)).toEqual(['rate_limit', 'success'])
    expect(new Set(leases.map(({ scope }) => scope)).size).toBe(2)
    const [{ nextSyncAt }] = await db
      .select()
      .from(assistantSourceAccount)
      .where(eq(assistantSourceAccount.id, ada.accountId))
    const wait = nextSyncAt.getTime() - Date.now()
    expect(wait).toBeGreaterThan(100_000)
    expect(wait).toBeLessThanOrEqual(120_000)
  })

  it('hold off the other accounts drawing on a workspace allowance a listing was refused, and no others', async () => {
    const [ada, bob, cy] = [await addSlack(), await addSlack(), await addSlack()]
    const grace = await bind(await addPerson(organizationId), 'slack', 'T2')
    const [one, two] = [await addDrive(), await addDrive()]
    slack.add({ id: 'C1', name: 'general' })
    await db
      .update(assistantSourceAccount)
      .set({ nextSyncAt: new Date(0) })
      .where(eq(assistantSourceAccount.organizationId, organizationId))
    /** Its evidence runs out before the wait does, so it is tried, and paused, on its own. */
    await db
      .update(assistantSourceAccount)
      .set({ confirmedAt: new Date(Date.now() - 24 * HOUR_MS + 60_000) })
      .where(eq(assistantSourceAccount.id, cy.accountId))
    slack.refuse = ({ url, token }) =>
      token === ada.credentialId && url.pathname.endsWith('list') ? busy() : undefined
    drive.refuse = ({ token }) => (token === one.credentialId ? busy() : undefined)
    await list(ada, one)
    const rows = await db
      .select()
      .from(assistantSourceAccount)
      .where(eq(assistantSourceAccount.organizationId, organizationId))
    const isHeld = ({ accountId }: Bound) =>
      (rows.find(({ id }) => id === accountId)?.nextSyncAt.getTime() ?? 0) > Date.now() + 100_000
    expect([ada, bob, cy, grace, one, two].map(isHeld)).toEqual([
      true,
      true,
      false,
      false,
      true,
      false,
    ])
  })

  it("ask an account nothing more until its own limit lifts, and cost it none of an item's attempts", async () => {
    const people = [1, 2].map(() => addPerson(organizationId))
    const [ada, grace] = await Promise.all(
      people.map(async (person) => bind(await person, 'github'))
    )
    providers.on('api.github.com', ({ url, token }) => {
      if (url.pathname === '/user/repos')
        return ['a', 'b', 'c'].map((name) => ({
          full_name: `acme/${name}`,
          updated_at: 'x',
        }))
      return token === ada.credentialId
        ? Response.json(
            { message: 'API rate limit exceeded' },
            {
              status: 403,
              headers: {
                'x-ratelimit-remaining': '0',
                'x-ratelimit-reset': String(Math.floor(Date.now() / 1000) + 1800),
              },
            }
          )
        : []
    })
    await list(ada, grace)
    await db
      .update(assistantSourceAccount)
      .set({ lastUsedAt: new Date() })
      .where(eq(assistantSourceAccount.id, grace.accountId))
    await refresh()
    /** The other person's allowance still lists every repository. */
    expect(providers.count('/issues', grace.credentialId)).toBe(3)
    const waits = capacity.leases.filter(({ outcome }) => outcome === 'rate_limit')
    expect(waits.length).toBeGreaterThan(0)
    for (const { wait } of waits) expect(wait).toBeGreaterThan(1700_000)

    await db.delete(assistantSourceAccount).where(eq(assistantSourceAccount.id, grace.accountId))
    await passInterval()
    const before = providers.count('/issues')
    await refresh()
    expect(providers.count('/issues')).toBe(before + 1)
    const waiting = Object.values(await items(organizationId))
    expect(waiting.map(({ attempts }) => attempts)).toEqual([0, 0, 0])
    expect(waiting.every(({ status }) => status === 'active')).toBe(true)
  })

  it('wait for the limit that lifts first when everyone who can see an item is over their own', async () => {
    const [ada, bob] = [await addLinear(), await addLinear()]
    linear.addTeam({
      id: 'eng',
      name: 'Engineering',
      members: [ada.credentialId, bob.credentialId],
    })
    const issue = linear.addIssue({ team: 'eng', title: 'Plan' })
    await list(ada, bob)
    await refresh()
    /** Ada is asked first and is free again soonest; Bob, asked last, much later. */
    await db
      .update(assistantSourceAccount)
      .set({
        lastUsedAt: sql`CASE WHEN ${assistantSourceAccount.id} = ${bob.accountId} THEN now() END`,
      })
      .where(eq(assistantSourceAccount.organizationId, organizationId))
    linear.refuse = ({ token }) =>
      Response.json(
        { errors: [{ message: 'Rate limit exceeded' }] },
        { status: 429, headers: { 'Retry-After': token === ada.credentialId ? '60' : '1800' } }
      )
    await db
      .update(assistantSourceItem)
      .set({ version: 'changed', refreshAt: new Date(0) })
      .where(eq(assistantSourceItem.externalId, issue.id))
    await refreshDueItems(Date.now() + 60_000)
    const { refreshAt } = (await items(organizationId))[issue.id]
    expect(refreshAt?.getTime()).toBeLessThanOrEqual(Date.now() + 61_000)
  })

  it("hold up nobody else's documents while one account is over its own limit", async () => {
    const [ada, bob] = [await addLinear(), await addLinear()]
    linear.addTeam({ id: 'a', name: 'Ada only', members: [ada.credentialId] })
    linear.addTeam({ id: 'b', name: 'Bob only', members: [bob.credentialId] })
    for (let n = 0; n < 45; n++) linear.addIssue({ team: 'a', title: `A${n}` })
    const bobs = linear.addIssue({ team: 'b', title: 'B', description: 'Version 1' })
    await list(ada, bob)
    await refresh()
    linear.change(bobs, { description: 'Version 2' })
    /** Every issue changed, Ada's lead every claim, and Linear says she is over her limit. */
    linear.refuse = ({ token }) =>
      token === ada.credentialId
        ? Response.json(
            { errors: [{ message: 'Rate limit exceeded' }] },
            { status: 429, headers: { 'Retry-After': '1800' } }
          )
        : undefined
    await db
      .update(assistantSourceItem)
      .set({
        version: 'changed',
        refreshAt: sql`CASE WHEN ${assistantSourceItem.parentExternalId} = 'a'
          THEN ${new Date(0).toISOString()}::timestamp
          ELSE ${new Date(1000).toISOString()}::timestamp END`,
      })
      .where(eq(assistantSourceItem.isDocument, true))
    const before = providers.calls.filter(({ token }) => token === ada.credentialId).length
    await refreshDueItems(Date.now() + 60_000)
    expect(memory.readableBy(bob.token)[bobs.id]).toContain('Version 2')
    expect(providers.calls.filter(({ token }) => token === ada.credentialId).length - before).toBe(
      1
    )
  })

  const atlassianSession = async (key: 'jira' | 'confluence') => {
    const person = await addPerson(organizationId)
    const { credentialId, token } = await bind(person, key)
    return openSourceSession(SOURCE_PROVIDERS[key], {
      organizationId,
      userId: person.userId,
      credentialId,
      accountToken: token,
    })
  }
  const atlassianCall = {
    domain: 'acme.atlassian.net',
    cloudId: '11111111-1111-4111-8111-111111111111',
  }

  it("wait for a busy Atlassian site's allowance without holding a share of the app's", async () => {
    const session = await atlassianSession('jira')
    capacity.busy = 'source-jira-jira'
    await expect(
      session.call('jira_list_projects', atlassianCall, 'acme.atlassian.net')
    ).rejects.toMatchObject({ kind: 'rate_limited' })
    expect(capacity.leases.map(({ providerId }) => providerId)).toEqual([])
  })

  it.each([
    ['jira', 'jira-quota-tenant-based', 'failure'],
    ['jira', 'no reason', 'failure'],
    ['jira', 'jira-quota-global-based', 'rate_limit'],
    ['confluence', 'conf-tenant-based', 'failure'],
    ['confluence', 'conf-global-based', 'rate_limit'],
  ] as const)(
    "hold back the app's Atlassian allowance only for a limit Atlassian says is the app's (%s, %s)",
    async (key, said, appOutcome) => {
      const toolId = key === 'jira' ? 'jira_list_projects' : 'confluence_list_spaces'
      const reason = said === 'no reason' ? undefined : said
      const session = await atlassianSession(key)
      providers.on('api.atlassian.com', () =>
        Response.json(
          { errorMessages: ['Rate limit exceeded'], message: 'Rate limit exceeded' },
          {
            status: 429,
            headers: { 'Retry-After': '30', ...(reason && { 'RateLimit-Reason': reason }) },
          }
        )
      )
      await expect(session.call(toolId, atlassianCall, 'acme.atlassian.net')).rejects.toMatchObject(
        { kind: 'rate_limited' }
      )
      const outcomes = Object.fromEntries(
        capacity.leases.map(({ providerId, outcome }) => [providerId, outcome])
      )
      expect(outcomes).toEqual({
        [`source-${key}-${key}`]: 'rate_limit',
        'source-atlassian': appOutcome,
      })
    }
  )

  it('hold back the next call to a provider that asked for a pause', async () => {
    capacity.isReal = true
    const ada = await addSlack()
    slack.refuse = busy
    await list(ada)
    const calls = providers.calls.length
    expect(calls).toBeGreaterThan(0)
    slack.refuse = undefined
    await list(ada)
    expect(providers.calls).toHaveLength(calls)
  })
})

it('does nothing for an organization that has the feature off', async () => {
  const ada = await addSlack()
  slack.add({ id: 'C1', name: 'general' })
  const flags = await import('@/lib/core/config/feature-flags')
  const off = vi.spyOn(flags, 'isFeatureEnabled').mockResolvedValue(false)
  try {
    await list(ada)
    await refresh()
  } finally {
    off.mockRestore()
  }
  expect(providers.calls).toEqual([])
  expect(memory.requests).toEqual([])
  expect(await items(organizationId)).toEqual({})
})

it('lists the sources that have waited longest first, however many come before them and stay due', async () => {
  const dueAt = (minutes: number) => new Date(Date.now() - minutes * 60_000)
  await db.insert(assistantSourceItem).values(
    [
      ['T1', 1],
      ['T2', 1],
      ['T3', 60],
    ].map(([tenant, minutes]) => ({
      id: generateId(),
      organizationId,
      provider: 'slack',
      tenant: String(tenant),
      type: 'channel',
      externalId: `C-${tenant}`,
      name: `#${tenant}`,
      version: '1',
      isDocument: false,
      refreshAt: dueAt(Number(minutes)),
    }))
  )
  expect((await listDueSources(2)).map(({ tenant }) => tenant)[0]).toBe('T3')
})

it('puts off what was due when the feature is turned off, so no worker starts for it each minute', async () => {
  const ada = await addSlack()
  slack.add({ id: 'C1', name: 'general' })
  await list(ada)
  await passInterval()
  expect(await listDueSources(1)).toHaveLength(1)
  const flags = await import('@/lib/core/config/feature-flags')
  const off = vi.spyOn(flags, 'isFeatureEnabled').mockResolvedValue(false)
  try {
    await refreshDueItems(Date.now() + 60_000)
  } finally {
    off.mockRestore()
  }
  expect(await listDueSources(1)).toEqual([])
})
