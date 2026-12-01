/**
 * Paging `list_my_activity` end to end against real Postgres: the caller's real membership and
 * the signed cursor carry the listing across pages, while each connected account is a fake
 * provider that reads a few items at a time, newest first, up to the bound it is given. Following
 * nextCursor must return every item exactly once, newest first.
 */
import type { OAuthAccessTokenPrincipal } from '@sim/auth/principal'
import { db } from '@sim/db'
import { member, organization, user } from '@sim/db/schema'
import { generateId } from '@sim/utils/id'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { NativeSearchError } from '@/lib/sim-search/live/http'
import type { LiveAccount, NativeActivityInput, NativeDocument } from '@/lib/sim-search/live/types'

vi.hoisted(() => vi.stubEnv('MY_ACTIVITY', 'true'))

interface FakeItem {
  id: string
  at: string
}

const { fakes } = vi.hoisted(() => ({
  fakes: {
    accounts: [] as {
      account: LiveAccount
      items: FakeItem[]
      readSize: number
      /** Items one session can check before its request budget runs out; unlimited when unset. */
      verifyBudget?: number
    }[],
    reads: 0,
  },
}))

vi.mock('@/lib/sim-search/live/accounts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/sim-search/live/accounts')>()),
  listLiveAccounts: async () => fakes.accounts.map(({ account }) => account),
  resolveListedLiveAccount: async (_owner: unknown, _userId: string, account: LiveAccount) => ({
    account,
    accessToken: 'fake',
  }),
}))

vi.mock('@/lib/sim-search/live/account-session', () => ({
  openLiveAccountSession: async ({ resolved }: { resolved: { account: LiveAccount } }) => {
    const fake = fakes.accounts.find(({ account }) => account.id === resolved.account.id)
    if (!fake) throw new Error('Unknown fake account')
    let verified = 0
    return {
      policy: {},
      servicePartial: false,
      verifySharesPreviewBudget: false,
      close: async () => undefined,
      verify: async () => {
        if (fake.verifyBudget !== undefined && ++verified > fake.verifyBudget)
          throw new NativeSearchError(
            'unavailable',
            'Request budget reached. Narrow the query.',
            undefined,
            undefined,
            'request_budget_exceeded'
          )
        return true
      },
      async activity(input: NativeActivityInput) {
        fakes.reads++
        const window = fake.items.filter(
          (item) =>
            Date.parse(item.at) <= Date.parse(input.end) &&
            Date.parse(item.at) >= Date.parse(input.start)
        )
        const read = window.slice(0, fake.readSize)
        return {
          streams: [
            {
              events: read.map((item) => ({
                document: {
                  id: item.id,
                  title: item.id,
                  url: `https://example.com/${item.id}`,
                  content: item.id,
                } satisfies NativeDocument,
                at: item.at,
                action: 'sent' as const,
                collaborators: [],
              })),
              more: window.length > read.length,
              scannedTo: read.at(-1)?.at,
            },
          ],
        }
      },
    }
  },
}))

const { listMyActivity } = await import('@/lib/sim-search/live/activity')

const organizationId = generateId()
const userId = generateId()

const principal: OAuthAccessTokenPrincipal = {
  kind: 'oauth_access_token',
  userId,
  clientId: 'mcp-client',
  tokenId: generateId(),
  scopes: ['search:read'],
  expiresAt: new Date(Date.now() + 3_600_000),
}

function account(id: string, provider: LiveAccount['provider']): LiveAccount {
  return { id, provider, providerId: provider, displayName: id, type: 'oauth', scopes: [] }
}

/** Items newest first, one every `stepHours`, starting `firstHoursAgo` before now. */
function items(prefix: string, count: number, firstHoursAgo: number, stepHours: number) {
  return Array.from({ length: count }, (_, index) => ({
    id: `${prefix}-${index}`,
    at: new Date(Date.now() - (firstHoursAgo + index * stepHours) * 3_600_000).toISOString(),
  }))
}

beforeAll(async () => {
  const now = new Date()
  await db.insert(user).values({
    id: userId,
    name: 'Paging person',
    email: `${userId}@example.test`,
    emailVerified: true,
    createdAt: now,
    updatedAt: now,
  })
  await db
    .insert(organization)
    .values({ id: organizationId, slug: organizationId, name: 'Paging fixture', createdAt: now })
  await db.insert(member).values({ id: generateId(), organizationId, userId, role: 'member' })
})

afterAll(async () => {
  await db.delete(organization).where(eq(organization.id, organizationId))
  await db.delete(user).where(eq(user.id, userId))
  vi.unstubAllEnvs()
})

it('returns every item of every account exactly once, newest first, across pages', async () => {
  fakes.accounts = [
    { account: account('chat-account', 'slack'), items: items('chat', 9, 2, 7), readSize: 3 },
    { account: account('mail-account', 'gmail'), items: items('mail', 6, 5, 11), readSize: 4 },
  ]
  const expected = fakes.accounts
    .flatMap(({ items: list }) => list)
    .sort((left, right) => Date.parse(right.at) - Date.parse(left.at))
    .map((item) => item.id)
  /** Each listing changes its page size after the first page, as a continuation may. */
  for (const [firstTopK, laterTopK] of [
    [2, 2],
    [10, 10],
    [2, 7],
    [10, 3],
  ]) {
    const seen: string[] = []
    let cursor: string | undefined
    for (let page = 0; page < 30 && (page === 0 || cursor); page++) {
      const result = await listMyActivity.execute({
        principal,
        input: {
          organizationId,
          topK: page ? laterTopK : firstTopK,
          ...(cursor ? { cursor } : {}),
        },
      })
      seen.push(...result.items.map(({ title }) => title))
      for (const item of result.items)
        expect(item.citationUrl).toBe(`https://example.com/${item.title}`)
      expect(result).not.toHaveProperty('truncated')
      cursor = result.nextCursor
    }
    expect(cursor).toBeUndefined()
    expect(seen).toEqual(expected)
  }
})

it('returns every item once when each page can check fewer items than it reads', async () => {
  fakes.accounts = [
    {
      account: account('drive-account', 'google_drive'),
      items: items('file', 8, 2, 5),
      readSize: 5,
      verifyBudget: 3,
    },
  ]
  const expected = fakes.accounts[0]?.items.map((item) => item.id)
  const seen: string[] = []
  let cursor: string | undefined
  for (let page = 0; page < 10 && (page === 0 || cursor); page++) {
    const result = await listMyActivity.execute({
      principal,
      input: { organizationId, topK: 10, ...(cursor ? { cursor } : {}) },
    })
    seen.push(...result.items.map(({ title }) => title))
    if (cursor === undefined)
      expect(result.sources[0]).toMatchObject({
        status: 'partial',
        message: expect.stringContaining('continue with nextCursor'),
      })
    cursor = result.nextCursor
  }
  expect(cursor).toBeUndefined()
  expect(seen).toEqual(expected)
})

it('reaches past entries it already returned at the bound before checking new ones', async () => {
  const instant = new Date(Date.now() - 4 * 3_600_000).toISOString()
  fakes.accounts = [
    {
      account: account('drive-account', 'google_drive'),
      items: Array.from({ length: 6 }, (_, index) => ({ id: `same-${index}`, at: instant })),
      readSize: 6,
      verifyBudget: 3,
    },
  ]
  const seen: string[] = []
  let cursor: string | undefined
  for (let page = 0; page < 10 && (page === 0 || cursor); page++) {
    const result = await listMyActivity.execute({
      principal,
      input: { organizationId, topK: 10, ...(cursor ? { cursor } : {}) },
    })
    seen.push(...result.items.map(({ title }) => title))
    cursor = result.nextCursor
  }
  expect(cursor).toBeUndefined()
  expect(seen.sort()).toEqual(fakes.accounts[0]?.items.map((item) => item.id).sort())
})

it('admits every account a page reads before reading any, and reads none when refused', async () => {
  fakes.accounts = [
    { account: account('chat-account', 'slack'), items: items('chat', 2, 2, 7), readSize: 3 },
    { account: account('mail-account', 'gmail'), items: items('mail', 2, 5, 11), readSize: 4 },
  ]
  fakes.reads = 0
  const admitted: number[] = []
  await expect(
    listMyActivity.execute({
      principal,
      input: {
        organizationId,
        admitReads: async (accounts) => {
          admitted.push(accounts)
          throw new Error('rate limited')
        },
      },
    })
  ).rejects.toThrow('rate limited')
  expect(admitted).toEqual([2])
  expect(fakes.reads).toBe(0)
})

it('names the connected sources it does not cover once, not as a status each', async () => {
  fakes.accounts = [
    { account: account('chat-account', 'slack'), items: items('chat', 1, 2, 7), readSize: 3 },
    { account: account('notes-a', 'notion'), items: [], readSize: 1 },
    { account: account('notes-b', 'notion'), items: [], readSize: 1 },
    { account: account('docs-account', 'coda'), items: [], readSize: 1 },
  ]
  const result = await listMyActivity.execute({ principal, input: { organizationId } })
  expect(result.unsupported?.sources).toEqual(['notion', 'coda'])
  expect(result.sources.map(({ source }) => source)).toEqual(['slack'])
})

it('reads a GitLab administrator source, whose entries are the viewer’s own verified events', async () => {
  fakes.accounts = [
    {
      account: { ...account('gitlab-source', 'gitlab'), type: 'admin_source' },
      items: items('gitlab', 2, 3, 5),
      readSize: 3,
    },
  ]
  const result = await listMyActivity.execute({ principal, input: { organizationId } })
  expect(result.items.map(({ title }) => title)).toEqual(['gitlab-0', 'gitlab-1'])
  expect(result.unsupported).toBeUndefined()
})
