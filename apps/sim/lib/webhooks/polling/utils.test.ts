import { dbChainMockFns, queueTableRows, resetDbChainMock, schemaMock } from '@sim/testing'
import { authOAuthUtilsMock, authOAuthUtilsMockFns } from '@sim/testing/mocks/auth-oauth-utils.mock'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/oauth/credential-service', () => authOAuthUtilsMock)
vi.mock('@/triggers/constants', () => ({ MAX_CONSECUTIVE_FAILURES: 5 }))

import { sql } from 'drizzle-orm'
import { OutboundRoutingError } from '@/lib/core/network/routing'
import { CredentialRevokedError } from '@/lib/oauth/credential-revoked'
import {
  holdsCursorPastCompletedItems,
  isPollBackedOff,
  PollAdmissionRefusedError,
  PollFetchError,
  readPollRetryAfterMs,
  recordPollSourceFailure,
  resolveOAuthCredential,
  skipUncountedPollFailure,
  throwIfAdmissionRefused,
  updateWebhookProviderConfig,
} from '@/lib/webhooks/polling/utils'

afterAll(resetDbChainMock)

const logger = { error: vi.fn(), warn: vi.fn(), info: vi.fn() } as never

/** Every value interpolated into a `sql` template, with `sql.param(value)` binds unwrapped. */
function allInterpolatedValues(): unknown[] {
  const params = new Map(
    vi
      .mocked(sql.param)
      .mock.results.map((result, index) => [
        result.value,
        vi.mocked(sql.param).mock.calls[index][0],
      ])
  )
  return vi
    .mocked(sql)
    .mock.calls.flatMap(([, ...values]) => values)
    .map((value) => (params.has(value) ? params.get(value) : value))
}

describe('updateWebhookProviderConfig (atomic jsonb merge)', () => {
  beforeEach(() => {
    resetDbChainMock()
  })

  it('merges defined keys (null preserved) and removes undefined keys', async () => {
    await updateWebhookProviderConfig(
      'wh-1',
      { historyId: 'h1', cleared: undefined, nulled: null },
      logger
    )

    expect(dbChainMockFns.update).toHaveBeenCalledTimes(1)
    expect(allInterpolatedValues()).toContain(JSON.stringify({ historyId: 'h1', nulled: null }))
    expect(allInterpolatedValues()).toContain('cleared')
  })
})

describe('poll source backoff', () => {
  const pollStartedAt = Date.parse('2026-10-09T12:00:00.000Z')
  const minutes = (count: number) => count * 60_000

  beforeEach(() => {
    resetDbChainMock()
    vi.useFakeTimers({ now: pollStartedAt + 30_000 })
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  /** Records one source failure on a webhook whose config carries `previousFailures`, returning the merged config update. */
  async function failOnce(previousFailures: number, error: unknown = new Error('feed down')) {
    await recordPollSourceFailure(
      {
        id: 'wh-1',
        providerConfig: previousFailures ? { pollSourceFailures: previousFailures } : {},
      },
      pollStartedAt,
      error,
      'poll failed',
      logger
    )
    const merged = allInterpolatedValues().find(
      (value) => typeof value === 'string' && value.includes('pollBackoffUntil')
    )
    return JSON.parse(String(merged)) as Record<string, unknown>
  }

  it.each([
    { previousFailures: 0, waitMinutes: 1 },
    { previousFailures: 1, waitMinutes: 2 },
    { previousFailures: 4, waitMinutes: 16 },
    { previousFailures: 40, waitMinutes: 60 },
  ])(
    'after $previousFailures earlier source failures, waits about $waitMinutes minutes from the poll start',
    async ({ previousFailures, waitMinutes }) => {
      const stored = await failOnce(previousFailures)
      const waitMs = Date.parse(String(stored.pollBackoffUntil)) - pollStartedAt

      expect(stored.pollSourceFailures).toBe(previousFailures + 1)
      expect(waitMs).toBeGreaterThanOrEqual(minutes(waitMinutes) * 0.8)
      expect(waitMs).toBeLessThanOrEqual(minutes(waitMinutes) * 1.2)
    }
  )

  it('keeps a webhook backed off until its window ends', () => {
    const until = pollStartedAt + minutes(16)
    const stored = { pollBackoffUntil: new Date(until).toISOString() }

    expect(isPollBackedOff(stored, until - minutes(1))).toBe(true)
    expect(isPollBackedOff(stored, until)).toBe(false)
  })

  it("waits out a Retry-After longer than the failure backoff, counted from the source's answer", async () => {
    const stored = await failOnce(0, new PollFetchError('rate limited', 429, minutes(10)))
    expect(Date.parse(String(stored.pollBackoffUntil))).toBe(Date.now() + minutes(10))
  })

  /** Whether any write in this test incremented the webhook's consecutive-failure count. */
  function countedAFailure(): boolean {
    return dbChainMockFns.set.mock.calls.some(([values]) => 'failedCount' in Object(values))
  }

  it('counts an ordinary source failure toward the auto-disable', async () => {
    await failOnce(0)
    expect(countedAFailure()).toBe(true)
  })

  it('backs off an egress outage without counting it against the webhook', async () => {
    const outage = new Error('feed fetch failed', {
      cause: new OutboundRoutingError('GATEWAY_UNAVAILABLE'),
    })
    const stored = await failOnce(0, outage)

    expect(stored.pollSourceFailures).toBe(1)
    expect(countedAFailure()).toBe(false)
  })

  it('ignores a missing or malformed window', () => {
    for (const config of [{}, { pollBackoffUntil: 'not-a-date' }, { pollBackoffUntil: 42 }, null]) {
      expect(isPollBackedOff(config, pollStartedAt)).toBe(false)
    }
  })
})

describe('readPollRetryAfterMs', () => {
  it.each([
    { header: '120', body: '', expected: 120_000 },
    { header: null, body: '{"description":"Too Many Requests: FLOOD_WAIT_12"}', expected: 12_000 },
    { header: null, body: 'FLOOD_WAIT_999999', expected: 24 * 60 * 60_000 },
    { header: '9999999', body: '', expected: 24 * 60 * 60_000 },
    { header: null, body: 'rate limited', expected: null },
  ])('reads $header / $body', ({ header, body, expected }) => {
    expect(readPollRetryAfterMs(header, body)).toBe(expected)
  })
})

describe('skipUncountedPollFailure', () => {
  it('skips a poll stopped by an egress outage anywhere in the cause chain', () => {
    const outage = new Error('token refresh failed', {
      cause: new OutboundRoutingError('ROUTE_BLOCKED'),
    })
    expect(skipUncountedPollFailure(outage, logger, 'wh-1')).toBe('skipped')
  })

  it('leaves any other failure to be counted', () => {
    expect(skipUncountedPollFailure(new Error('invalid_grant'), logger, 'wh-1')).toBeNull()
  })
})

describe('throwIfAdmissionRefused', () => {
  it.each([
    {
      refusal: 'admission capacity',
      result: { statusCode: 429, code: 'EXECUTION_CONCURRENCY_LIMIT', retryable: true },
      clearsOnItsOwn: true,
    },
    {
      refusal: 'an unreadable usage ledger',
      result: { statusCode: 402, retryable: true },
      clearsOnItsOwn: true,
    },
    {
      refusal: 'headroom held by runs in flight',
      result: { statusCode: 402, code: 'EXECUTION_PAYER_HEADROOM_EXHAUSTED', retryable: false },
      clearsOnItsOwn: true,
    },
    {
      refusal: 'a spent usage limit',
      result: { statusCode: 402, code: 'USAGE_LIMIT_EXCEEDED' },
      clearsOnItsOwn: false,
    },
  ])('stops the batch on $refusal', ({ result, clearsOnItsOwn }) => {
    let refusal: unknown
    try {
      throwIfAdmissionRefused({ success: false, error: 'refused', ...result })
    } catch (error) {
      refusal = error
    }

    expect(refusal).toBeInstanceOf(PollAdmissionRefusedError)
    expect(holdsCursorPastCompletedItems(refusal)).toBe(clearsOnItsOwn)
  })

  it.each([
    { failure: 'a missing trigger block', statusCode: 404 },
    { failure: 'an enqueue error', statusCode: 500 },
  ])('leaves $failure to the poller as an item failure', ({ failure: _failure, ...result }) => {
    expect(() =>
      throwIfAdmissionRefused({ success: false, error: 'failed', ...result })
    ).not.toThrow()
  })
})

describe('resolveOAuthCredential', () => {
  const revoked = new CredentialRevokedError('The google credential was revoked by the provider')

  it('surfaces a revoked credential to the poll instead of a generic token failure', async () => {
    authOAuthUtilsMockFns.mockResolveOAuthAccountId.mockResolvedValue({
      accountId: 'account-1',
      credentialType: 'oauth',
    })
    queueTableRows(schemaMock.account, [{ id: 'account-1', userId: 'owner-1' }])
    authOAuthUtilsMockFns.mockRefreshAccessTokenIfNeeded.mockRejectedValue(revoked)

    await expect(
      resolveOAuthCredential(
        { id: 'wh-1', providerConfig: { credentialId: 'credential-1' } } as never,
        'google-email',
        'request-1'
      )
    ).rejects.toBe(revoked)
    expect(authOAuthUtilsMockFns.mockRefreshAccessTokenIfNeeded).toHaveBeenCalledWith(
      'account-1',
      'owner-1',
      'request-1',
      undefined,
      undefined,
      { throwIfRevoked: true }
    )
  })
})
