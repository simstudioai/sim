import { readTestRedisUrl } from '@sim/db/testing/test-infrastructure'
import { generateId } from '@sim/utils/id'
import Redis from 'ioredis'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { env } from '@/lib/core/config/env'
import { getRedisClient } from '@/lib/core/config/redis'
import {
  ProviderAdmissionTimeoutError,
  type ProviderIdentity,
  recordProviderCooldown,
  waitForProviderAdmission,
} from '@/lib/core/rate-limiter/provider-admission'
import type { RateLimitStorageAdapter } from '@/lib/core/rate-limiter/storage/adapter'
import { RedisTokenBucket } from '@/lib/core/rate-limiter/storage/redis-token-bucket'

const redisUrl = readTestRedisUrl()

describe('Redis provider admission', () => {
  describe('real shared buckets', () => {
    let redis: Redis | undefined
    let first: RateLimitStorageAdapter
    let second: RateLimitStorageAdapter
    let key: string
    let now: Date

    beforeAll(async () => {
      redis = new Redis(redisUrl, { lazyConnect: true, maxRetriesPerRequest: 0 })
      await redis.connect()
      first = new RedisTokenBucket(redis)
      second = new RedisTokenBucket(redis)
    })

    beforeEach(() => {
      now = new Date()
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(now)
      key = `provider-integration:${generateId()}`
    })

    afterEach(async () => {
      vi.useRealTimers()
      await Promise.all(
        [key, `${key}:requests`, `${key}:tokens`, `${key}:cooldown`, `${key}:quota`].map((item) =>
          first.resetBucket(item)
        )
      )
    })

    afterAll(async () => {
      await redis?.quit()
    })

    it('admits only the shared burst under concurrent callers', async () => {
      const config = { maxTokens: 8, refillRate: 1, refillIntervalMs: 1000 }
      const results = await Promise.all(
        Array.from({ length: 40 }, (_, index) =>
          (index % 2 === 0 ? first : second).consumeTokens(key, 1, config)
        )
      )
      expect(results.filter((result) => result.allowed)).toHaveLength(8)
      expect(results.every((result) => result.tokensRemaining >= 0)).toBe(true)
      expect(await first.getTokenStatus(key, config)).toMatchObject({ tokensAvailable: 0 })
    })

    it('preserves fractional refills and returns the full admission wait', async () => {
      const config = { maxTokens: 1, refillRate: 0.25, refillIntervalMs: 1000 }
      expect(await first.consumeTokens(key, 1, config)).toMatchObject({ allowed: true })
      vi.setSystemTime(now.getTime() + 1000)
      expect(await second.consumeTokens(key, 1, config)).toMatchObject({
        allowed: false,
        tokensRemaining: 0.25,
        retryAfterMs: 3000,
      })
      expect(await first.getTokenStatus(key, config)).toMatchObject({ tokensAvailable: 0.25 })
      vi.setSystemTime(now.getTime() + 4000)
      expect(await second.consumeTokens(key, 1, config)).toMatchObject({
        allowed: true,
        tokensRemaining: 0,
      })
    })

    it('retains minute-scale token budgets until a complete refill is possible', async () => {
      const config = { maxTokens: 600_000, refillRate: 10_000, refillIntervalMs: 1000 }
      expect(await first.consumeTokens(key, 600_000, config)).toMatchObject({ allowed: true })
      if (redis) {
        expect(await redis.pttl(`ratelimit:tb:${key}`)).toBeGreaterThan(60_000)
      }
      vi.setSystemTime(now.getTime() + 3000)
      expect(await second.consumeTokens(key, 600_000, config)).toMatchObject({
        allowed: false,
        tokensRemaining: 30_000,
        retryAfterMs: 57_000,
      })
      vi.setSystemTime(now.getTime() + 60_000)
      expect(await first.consumeTokens(key, 600_000, config)).toMatchObject({
        allowed: true,
        tokensRemaining: 0,
      })
    })

    it('refills fractional reservations by whole intervals and returns the full wait', async () => {
      const reservation = {
        key: `${key}:requests`,
        cost: 1,
        config: { maxTokens: 1, refillRate: 0.25, refillIntervalMs: 1000 },
      }
      const options = { cooldownKeys: [`${key}:cooldown`], deadlineAt: now.getTime() + 600_000 }
      expect(await first.consumeTokensAtomically([reservation], options)).toEqual({
        allowed: true,
        retryAfterMs: 0,
      })
      vi.setSystemTime(now.getTime() + 1500)
      expect(await second.consumeTokensAtomically([reservation], options)).toEqual({
        allowed: false,
        retryAfterMs: 2500,
      })
      expect(await first.getTokenStatus(reservation.key, reservation.config)).toMatchObject({
        tokensAvailable: 0.25,
        lastRefillAt: new Date(now.getTime() + 1000),
      })
      vi.setSystemTime(now.getTime() + 4000)
      expect(await second.consumeTokensAtomically([reservation], options)).toEqual({
        allowed: true,
        retryAfterMs: 0,
      })
      expect(await first.getTokenStatus(reservation.key, reservation.config)).toMatchObject({
        tokensAvailable: 0,
        lastRefillAt: new Date(now.getTime() + 4000),
      })
    })

    it.each([
      { state: 'new', spentRequests: 0, spentTokens: 0, admitted: 8, remainingTokens: 20 },
      { state: 'existing', spentRequests: 2, spentTokens: 20, admitted: 6, remainingTokens: 20 },
      { state: 'partial', spentRequests: 0, spentTokens: 20, admitted: 8, remainingTokens: 0 },
    ])('reserves $state buckets atomically despite reversed caller order', async (fixture) => {
      const requests = {
        key: `${key}:requests`,
        cost: 1,
        config: { maxTokens: 8, refillRate: 1, refillIntervalMs: 1000 },
      }
      const tokens = {
        key: `${key}:tokens`,
        cost: 10,
        config: { maxTokens: 100, refillRate: 10, refillIntervalMs: 1000 },
      }
      const options = {
        cooldownKeys: [`${key}:cooldown`, `${key}:quota`],
        deadlineAt: now.getTime() + 10_000,
      }
      if (fixture.spentRequests > 0) {
        await first.consumeTokens(requests.key, fixture.spentRequests, requests.config)
        await first.setCooldownUntil(`${key}:quota`, now)
      }
      if (fixture.spentTokens > 0) {
        await first.consumeTokens(tokens.key, fixture.spentTokens, tokens.config)
        await first.setCooldownUntil(`${key}:cooldown`, now)
      }
      const results = await Promise.all(
        Array.from({ length: 40 }, (_, index) =>
          (index % 2 ? first : second).consumeTokensAtomically(
            index % 2 ? [requests, tokens] : [tokens, requests],
            {
              ...options,
              cooldownKeys: index % 2 ? options.cooldownKeys : [...options.cooldownKeys].reverse(),
            }
          )
        )
      )
      expect(results.filter((result) => result.allowed)).toHaveLength(fixture.admitted)
      expect(await first.getTokenStatus(tokens.key, tokens.config)).toMatchObject({
        tokensAvailable: fixture.remainingTokens,
      })
      expect(await second.getTokenStatus(requests.key, requests.config)).toMatchObject({
        tokensAvailable: 0,
      })
      vi.setSystemTime(now.getTime() + 1000)
      expect(await second.consumeTokensAtomically([requests, tokens], options)).toMatchObject({
        allowed: true,
      })
      expect(await first.getTokenStatus(tokens.key, tokens.config)).toMatchObject({
        tokensAvailable: fixture.remainingTokens,
      })
    })

    it('shares rate-limit and quota pauses, preserving the latest reset under concurrent writers', async () => {
      const reservation = {
        key: `${key}:tokens`,
        cost: 10,
        config: { maxTokens: 100, refillRate: 10, refillIntervalMs: 1000 },
      }
      const options = {
        cooldownKeys: [`${key}:cooldown`, `${key}:quota`],
        deadlineAt: now.getTime() + 600_000,
      }
      await Promise.all([
        first.setCooldownUntil(`${key}:cooldown`, new Date(now.getTime() + 2000)),
        second.setCooldownUntil(`${key}:cooldown`, new Date(now.getTime() + 5000)),
        first.setCooldownUntil(`${key}:quota`, new Date(now.getTime() + 300_000)),
      ])
      expect(await second.getCooldownUntil(`${key}:cooldown`)).toEqual(
        new Date(now.getTime() + 5000)
      )
      expect(await second.consumeTokensAtomically([reservation], options)).toEqual({
        allowed: false,
        retryAfterMs: 300_000,
      })
      expect(await first.getTokenStatus(reservation.key, reservation.config)).toMatchObject({
        tokensAvailable: 100,
      })
      vi.setSystemTime(now.getTime() + 300_000)
      expect(await first.consumeTokensAtomically([reservation], options)).toEqual({
        allowed: true,
        retryAfterMs: 0,
      })
    })

    it('spends no dimension for cancelled or expired admission', async () => {
      const reservation = {
        key: `${key}:tokens`,
        cost: 10,
        config: { maxTokens: 100, refillRate: 10, refillIntervalMs: 1000 },
      }
      const options = { cooldownKeys: [`${key}:cooldown`], deadlineAt: now.getTime() }
      expect(await first.consumeTokensAtomically([reservation], options)).toEqual({
        allowed: false,
        retryAfterMs: 0,
      })
      await expect(
        second.consumeTokensAtomically([reservation], {
          ...options,
          deadlineAt: now.getTime() + 1000,
          signal: AbortSignal.abort(new Error('cancelled')),
        })
      ).rejects.toThrow('cancelled')
      expect(await first.getTokenStatus(reservation.key, reservation.config)).toMatchObject({
        tokensAvailable: 100,
      })
    })

    it('applies a reduced capacity immediately to an existing bucket', async () => {
      const config = { maxTokens: 8, refillRate: 1, refillIntervalMs: 1000 }
      await first.consumeTokens(key, 1, config)
      expect(await second.consumeTokens(key, 2, { ...config, maxTokens: 2 })).toMatchObject({
        allowed: true,
        tokensRemaining: 0,
      })
      expect(await first.consumeTokens(key, 1, { ...config, maxTokens: 2 })).toMatchObject({
        allowed: false,
      })
    })
  })

  describe('per-provider embedding defaults', () => {
    const storage = new RedisTokenBucket(getRedisClient())
    const originalBudgets = {
      KB_CONFIG_EMBEDDING_REQUESTS_PER_MINUTE: env.KB_CONFIG_EMBEDDING_REQUESTS_PER_MINUTE,
      KB_CONFIG_EMBEDDING_TOKENS_PER_MINUTE: env.KB_CONFIG_EMBEDDING_TOKENS_PER_MINUTE,
    }
    let identities: ProviderIdentity[]

    function embeddingIdentity(providerId: string): ProviderIdentity {
      const identity = {
        providerId,
        credentialFingerprint: generateId(),
        operation: 'embedding' as const,
      }
      identities.push(identity)
      return identity
    }

    function bucketKeys(identity: ProviderIdentity): string[] {
      const key = `provider:embedding:${identity.providerId}:${identity.credentialFingerprint}`
      return ['requests', 'tokens', 'bulk:requests', 'bulk:tokens', 'cooldown', 'quota'].map(
        (suffix) => `${key}:${suffix}`
      )
    }

    beforeEach(() => {
      identities = []
      Object.assign(env, {
        KB_CONFIG_EMBEDDING_REQUESTS_PER_MINUTE: undefined,
        KB_CONFIG_EMBEDDING_TOKENS_PER_MINUTE: undefined,
      })
    })

    afterEach(async () => {
      Object.assign(env, originalBudgets)
      for (const identity of identities) {
        for (const key of bucketKeys(identity)) await storage.resetBucket(key)
      }
    })

    it('admits a local Ollama burst far beyond the cloud default, through the shared pauses only', async () => {
      const identity = embeddingIdentity('ollama')
      const burst = await Promise.allSettled(
        Array.from({ length: 200 }, () =>
          waitForProviderAdmission({ ...identity, inputTokens: 50, maxWaitMs: 5000 })
        )
      )
      /** The old shared default admitted a burst of 64, then 10 a second: about 114 in this window. */
      expect(burst.filter((result) => result.status === 'fulfilled')).toHaveLength(200)
      expect(
        await getRedisClient().exists(...bucketKeys(identity).map((key) => `ratelimit:tb:${key}`))
      ).toBe(0)

      await recordProviderCooldown(identity, 60_000)
      await expect(
        waitForProviderAdmission({ ...identity, inputTokens: 50, maxWaitMs: 500 })
      ).rejects.toMatchObject({ name: 'ProviderAdmissionTimeoutError' })

      const exhausted = embeddingIdentity('ollama')
      await recordProviderCooldown(exhausted, 60_000, true)
      await expect(
        waitForProviderAdmission({ ...exhausted, inputTokens: 50, maxWaitMs: 500 })
      ).rejects.toMatchObject({ name: 'ProviderQuotaExhaustedError' })
    })

    it('holds Bedrock to its own token default, below the shared cloud default', async () => {
      const identity = embeddingIdentity('bedrock')
      await waitForProviderAdmission({ ...identity, inputTokens: 300_000, maxWaitMs: 1000 })
      const error = await waitForProviderAdmission({
        ...identity,
        inputTokens: 300_000,
        maxWaitMs: 1000,
      }).catch((reason: unknown) => reason)
      if (!(error instanceof ProviderAdmissionTimeoutError)) {
        throw new Error('Expected the second Bedrock reservation to wait for the token refill')
      }
      /** 300,000 tokens refill at 5,000 a second, so the reservation needs most of a minute. */
      expect(error.retryAfterMs).toBeGreaterThan(50_000)
    })

    it('lets an explicit env budget replace the provider default', async () => {
      Object.assign(env, { KB_CONFIG_EMBEDDING_TOKENS_PER_MINUTE: '1000' })
      const ollama = embeddingIdentity('ollama')
      await waitForProviderAdmission({ ...ollama, inputTokens: 1000, maxWaitMs: 500 })
      await expect(
        waitForProviderAdmission({ ...ollama, inputTokens: 1000, maxWaitMs: 500 })
      ).rejects.toMatchObject({ name: 'ProviderAdmissionTimeoutError' })
      await expect(
        waitForProviderAdmission({
          ...embeddingIdentity('bedrock'),
          inputTokens: 2000,
          maxWaitMs: 500,
        })
      ).rejects.toThrow('exceeds the configured per-credential token budget')
    })
  })
})
