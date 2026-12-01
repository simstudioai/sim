/**
 * @vitest-environment node
 */
import { compareStrings } from '@sim/utils/string'
import { describe, expect, it } from 'vitest'
import {
  type AccountActivity,
  type ActivityBound,
  type ActivityEntry,
  mergeActivityPage,
  readActivityCursor,
  writeActivityCursor,
} from '@/lib/sim-search/live/activity-page'

const START = '2026-11-01T00:00:00.000Z'
const END = '2026-11-08T00:00:00.000Z'

const at = (hour: number) => new Date(Date.parse(START) + hour * 3_600_000).toISOString()

interface FakeAccount {
  id: string
  /** Items the provider holds, newest first, read `limit` at a time like a provider listing. */
  items: ActivityEntry[]
  limit: number
  /** Reads newest first without honoring the bound, as a listing whose bound is too coarse. */
  ignoresBound?: true
}

/** One provider read under a bound: items up to `end` (inclusive), newest first. */
function read(account: FakeAccount, bound: ActivityBound): AccountActivity<ActivityEntry> {
  const inWindow = account.items.filter(
    (item) =>
      (account.ignoresBound || Date.parse(item.at) <= Date.parse(bound.end)) && item.at >= START
  )
  const page = inWindow.slice(0, account.limit)
  return {
    accountId: account.id,
    bound,
    read: true,
    streams: [{ entries: page, more: inWindow.length > page.length, scannedTo: page.at(-1)?.at }],
  }
}

/** Pages through every account until no cursor remains, as a caller following nextCursor. */
function pageThrough(
  accounts: FakeAccount[],
  topK: number,
  fail: (accountId: string, page: number) => boolean = () => false
) {
  let bounds: Record<string, ActivityBound> = Object.fromEntries(
    accounts.map((account) => [account.id, { end: END, seen: [] }])
  )
  const pages: string[][] = []
  const stopped: string[] = []
  for (let page = 0; page < 50; page++) {
    const result = mergeActivityPage(
      accounts
        .filter((account) => bounds[account.id])
        .map((account) => {
          const bound = bounds[account.id] as ActivityBound
          return fail(account.id, page)
            ? { accountId: account.id, bound, read: false as const }
            : read(account, bound)
        }),
      { start: START },
      topK
    )
    pages.push(result.entries.map((entry) => `${entry.accountId}:${entry.key}`))
    stopped.push(...result.stopped.map((stop) => `${stop.accountId}:${stop.reason}`))
    if (!result.next) return { pages, stopped }
    bounds = result.next
  }
  throw new Error('Paging did not end')
}

function newestFirst(accounts: FakeAccount[]): string[] {
  return accounts
    .flatMap((account) => account.items.map((item) => ({ ...item, accountId: account.id })))
    .sort(
      (left, right) =>
        Date.parse(right.at) - Date.parse(left.at) ||
        compareStrings(left.accountId, right.accountId) ||
        compareStrings(left.key, right.key)
    )
    .map((entry) => `${entry.accountId}:${entry.key}`)
}

describe('mergeActivityPage', () => {
  it('returns every entry once and newest first when a listing is read a few items at a time', () => {
    const accounts: FakeAccount[] = [
      {
        id: 'chat',
        limit: 3,
        items: [
          { at: at(150), key: 'c1' },
          { at: at(120), key: 'c2' },
          { at: at(120), key: 'c3' },
          { at: at(90), key: 'c4' },
          { at: at(40), key: 'c5' },
          { at: at(30), key: 'c6' },
          { at: at(2), key: 'c7' },
        ],
      },
      {
        id: 'mail',
        limit: 50,
        items: [
          { at: at(160), key: 'm1' },
          { at: at(120), key: 'm2' },
          { at: at(60), key: 'm3' },
          { at: at(35), key: 'm4' },
          { at: at(1), key: 'm5' },
        ],
      },
    ]
    for (const topK of [2, 10]) {
      const { pages, stopped } = pageThrough(accounts, topK)
      expect(pages.flat()).toEqual(newestFirst(accounts))
      expect(pages.every((page) => page.length <= topK)).toBe(true)
      expect(stopped).toEqual([])
    }
  })

  it('retries an account that failed from where it stopped, losing none of its entries', () => {
    const accounts: FakeAccount[] = [
      {
        id: 'chat',
        limit: 2,
        items: [1, 2, 3, 4, 5, 6].map((hour) => ({ at: at(170 - hour * 20), key: `c${hour}` })),
      },
      {
        id: 'mail',
        limit: 50,
        items: [1, 2, 3].map((hour) => ({ at: at(165 - hour * 30), key: `m${hour}` })),
      },
    ]
    const { pages } = pageThrough(
      accounts,
      3,
      (accountId, page) => accountId === 'mail' && page === 0
    )
    expect(new Set(pages.flat())).toEqual(new Set(newestFirst(accounts)))
    expect(pages.flat()).toHaveLength(newestFirst(accounts).length)
  })

  it('carries a failed account to the next page when the others finish on this one', () => {
    const accounts: FakeAccount[] = [
      { id: 'chat', limit: 50, items: [{ at: at(100), key: 'c1' }] },
      { id: 'mail', limit: 50, items: [{ at: at(90), key: 'm1' }] },
    ]
    const { pages } = pageThrough(
      accounts,
      10,
      (accountId, page) => accountId === 'mail' && page === 0
    )
    expect(pages.flat()).toEqual(['chat:c1', 'mail:m1'])
  })

  it('returns no entry twice when a recovered account resumes above the others', () => {
    const accounts: FakeAccount[] = [
      {
        id: 'chat',
        limit: 2,
        items: [
          { at: at(80), key: 'c1' },
          { at: at(70), key: 'c2' },
          { at: at(60), key: 'c3' },
        ],
      },
      {
        id: 'mail',
        limit: 2,
        items: [
          { at: at(95), key: 'm1' },
          { at: at(90), key: 'm2' },
          { at: at(50), key: 'm3' },
        ],
      },
    ]
    const { pages } = pageThrough(
      accounts,
      1,
      (accountId, page) => accountId === 'mail' && page === 0
    )
    expect(pages.flat()).toHaveLength(6)
    expect(new Set(pages.flat()).size).toBe(6)
  })

  it('keeps paging the others after a recovered account catches up and finishes', () => {
    const accounts: FakeAccount[] = [
      {
        id: 'chat',
        limit: 2,
        items: [
          { at: at(80), key: 'c1' },
          { at: at(70), key: 'c2' },
          { at: at(60), key: 'c3' },
        ],
      },
      {
        id: 'mail',
        limit: 2,
        items: [
          { at: at(95), key: 'm1' },
          { at: at(90), key: 'm2' },
        ],
      },
    ]
    const { pages, stopped } = pageThrough(
      accounts,
      1,
      (accountId, page) => accountId === 'mail' && page === 0
    )
    expect(new Set(pages.flat())).toEqual(new Set(newestFirst(accounts)))
    expect(stopped).toEqual([])
  })

  it('stops only the account whose listing cannot reach its bound, paging the others', () => {
    const accounts: FakeAccount[] = [
      {
        id: 'busy',
        limit: 2,
        ignoresBound: true,
        items: [
          { at: at(170), key: 'b1' },
          { at: at(169), key: 'b2' },
          { at: at(10), key: 'b3' },
        ],
      },
      {
        id: 'mail',
        limit: 50,
        items: [
          { at: at(120), key: 'm1' },
          { at: at(100), key: 'm2' },
          { at: at(80), key: 'm3' },
        ],
      },
    ]
    const { pages, stopped } = pageThrough(accounts, 1)
    expect(pages.flat().filter((key) => key.startsWith('mail:'))).toEqual([
      'mail:m1',
      'mail:m2',
      'mail:m3',
    ])
    expect(stopped).toEqual(['busy:unreachable'])
  })

  it('retries a failed account once, then reports it instead of retrying again', () => {
    const accounts: FakeAccount[] = [
      {
        id: 'chat',
        limit: 2,
        items: [4, 3, 2, 1].map((hour) => ({ at: at(hour * 10), key: `c${hour}` })),
      },
      { id: 'mail', limit: 50, items: [{ at: at(5), key: 'm1' }] },
    ]
    const { pages, stopped } = pageThrough(accounts, 1, (accountId) => accountId === 'mail')
    expect(pages.flat()).toEqual(['chat:c4', 'chat:c3', 'chat:c2', 'chat:c1'])
    expect(stopped).toEqual(['mail:failed_again'])
  })

  it('stops only the account that cannot move past its bound, letting the others page on', () => {
    const accounts: FakeAccount[] = [
      {
        id: 'stuck',
        limit: 2,
        items: [1, 2, 3].map((index) => ({ at: at(100), key: `s${index}` })),
      },
      {
        id: 'mail',
        limit: 50,
        items: [
          { at: at(90), key: 'm1' },
          { at: at(80), key: 'm2' },
        ],
      },
    ]
    const { pages, stopped } = pageThrough(accounts, 10)
    expect(pages.flat().filter((key) => key.startsWith('mail:'))).toEqual(['mail:m1', 'mail:m2'])
    expect(stopped).toEqual(['stuck:no_progress'])
  })

  it('reports a failed account the listing ended before retrying', () => {
    const { stopped } = pageThrough(
      [
        { id: 'chat', limit: 50, items: [] },
        { id: 'mail', limit: 50, items: [{ at: at(5), key: 'm1' }] },
      ],
      10,
      (accountId) => accountId === 'mail'
    )
    expect(stopped).toEqual(['mail:not_retried'])
  })

  it('ends without a continuation when only failed accounts would continue', () => {
    const result = mergeActivityPage(
      [{ accountId: 'mail', bound: { end: END, seen: [] }, read: false }],
      { start: START },
      10
    )
    expect(result.next).toBeUndefined()
  })

  it('stops an account holding more entries at one instant than a read returns, instead of looping', () => {
    const accounts: FakeAccount[] = [
      {
        id: 'chat',
        limit: 2,
        items: [1, 2, 3, 4, 5].map((index) => ({ at: at(100), key: `c${index}` })),
      },
    ]
    const { pages, stopped } = pageThrough(accounts, 10)
    expect(new Set(pages.flat()).size).toBe(pages.flat().length)
    expect(stopped).toEqual(['chat:no_progress'])
  })

  it('stops an account with more entries at its bound than a cursor can name, rather than minting one', () => {
    const crowd = Array.from({ length: 60 }, (_, index) => ({ at: at(100), key: `c${index}` }))
    const result = mergeActivityPage(
      [
        {
          accountId: 'chat',
          bound: { end: END, seen: [] },
          read: true,
          streams: [{ entries: crowd, more: true, scannedTo: at(100) }],
        },
      ],
      { start: START },
      100
    )
    expect(result.entries).toHaveLength(60)
    expect(result.stopped).toEqual([{ accountId: 'chat', reason: 'crowded' }])
    expect(result.next).toBeUndefined()
  })

  it('leaves out entries outside the window and those an earlier page returned at its bound', () => {
    const result = mergeActivityPage(
      [
        {
          accountId: 'chat',
          bound: { end: at(100), seen: ['c1'] },
          read: true,
          streams: [
            {
              entries: [
                { at: at(110), key: 'later' },
                { at: at(100), key: 'c1' },
                { at: at(100), key: 'c2' },
                { at: '2026-10-31T23:00:00.000Z', key: 'earlier' },
              ],
              more: false,
            },
          ],
        },
      ],
      { start: START },
      10
    )
    expect(result.entries.map((entry) => entry.key)).toEqual(['c2'])
    expect(result.next).toBeUndefined()
  })
})

describe('activity cursors', () => {
  const cursor = {
    v: 1 as const,
    scope: 'A'.repeat(22),
    start: START,
    end: END,
    accounts: { chat: { end: at(50), seen: ['c1'] } },
  }

  it('reads back a cursor minted for the same caller and request', () => {
    expect(
      readActivityCursor(writeActivityCursor(cursor, 'secret'), cursor.scope, 'secret')
    ).toEqual(cursor)
  })

  it('refuses a cursor minted for another caller or request', () => {
    const value = writeActivityCursor(cursor, 'secret')
    expect(readActivityCursor(value, 'B'.repeat(22), 'secret')).toBeUndefined()
  })

  it('refuses a cursor whose bounds were altered', () => {
    const decoded = JSON.parse(
      Buffer.from(writeActivityCursor(cursor, 'secret'), 'base64url').toString('utf8')
    )
    decoded.accounts.chat.end = END
    const altered = Buffer.from(JSON.stringify(decoded)).toString('base64url')
    expect(readActivityCursor(altered, cursor.scope, 'secret')).toBeUndefined()
  })
})
