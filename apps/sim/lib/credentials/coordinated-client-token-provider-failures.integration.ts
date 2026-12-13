import { db } from '@sim/db'
import { clientCredentialToken } from '@sim/db/schema'
import { createDeferred } from '@sim/testing/helpers/deferred'
import { sleep } from '@sim/utils/helpers'
import { like } from 'drizzle-orm'
import { describe, expect, it, vi } from 'vitest'
import { encryptSecret } from '@/lib/core/security/encryption'
import {
  type CoordinatedClientTokenInput,
  invalidateCoordinatedClientToken,
  resolveCoordinatedClientToken,
} from '@/lib/credentials/coordinated-client-token'
import {
  applicationKey,
  cleanUpStoredTokens,
  failing,
  failureRowOf,
  input,
  NAMESPACE,
  previousBuildDecodesFailure,
  provider,
  rejecting,
  sha256Json,
} from '@/lib/credentials/coordinated-client-token.test-helpers'
import { TokenServiceAccountValidationError } from '@/lib/credentials/token-service-accounts/errors'
import { acquireAdvisoryXactLock } from '@/lib/db/advisory-locks'

cleanUpStoredTokens()

/** An exchange that issues one token valid for `lifetimeMs`, then fails with `then`. */
function issuingOnce(
  application: string,
  lifetimeMs: number,
  then: CoordinatedClientTokenInput['exchange']
) {
  return vi
    .fn<CoordinatedClientTokenInput['exchange']>()
    .mockResolvedValueOnce({
      accessToken: `${application}:token-1`,
      expiresAt: new Date(Date.now() + lifetimeMs),
    })
    .mockImplementation(then)
}

async function expireFailureRowsOf(application: string) {
  await db
    .update(clientCredentialToken)
    .set({ expiresAt: new Date(Date.now() - 1000) })
    .where(like(clientCredentialToken.id, `${applicationKey(NAMESPACE, [application])}:%`))
}

describe('coordinated token resolution while the provider fails', () => {
  it('serves the stored token while it is still valid when its early refresh is throttled', async () => {
    const exchange = issuingOnce('throttled-refresh', 4 * 60_000, failing(429))
    await resolveCoordinatedClientToken(input('throttled-refresh', exchange))

    for (let call = 0; call < 3; call++) {
      await expect(
        resolveCoordinatedClientToken(input('throttled-refresh', exchange))
      ).resolves.toMatchObject({ accessToken: 'throttled-refresh:token-1' })
    }
    expect(exchange).toHaveBeenCalledTimes(2)
  })

  it('reports the failed refresh once the stored token has run out', async () => {
    const exchange = issuingOnce('expired-refresh', 20_000, failing(429))
    await resolveCoordinatedClientToken(input('expired-refresh', exchange))

    await expect(
      resolveCoordinatedClientToken(input('expired-refresh', exchange))
    ).rejects.toMatchObject({ code: 'provider_unavailable', status: 429 })
  })

  it('stops serving the stored token once the provider refuses the credentials', async () => {
    const exchange = issuingOnce('refused-refresh', 4 * 60_000, rejecting())
    await resolveCoordinatedClientToken(input('refused-refresh', exchange))

    await expect(
      resolveCoordinatedClientToken(input('refused-refresh', exchange))
    ).rejects.toMatchObject({ code: 'invalid_credentials' })
    await expect(
      resolveCoordinatedClientToken(input('refused-refresh', exchange))
    ).rejects.toMatchObject({ code: 'invalid_credentials' })
    expect(exchange).toHaveBeenCalledTimes(2)
  })

  it('never serves a refused token again once the refusal memo ends and an outage follows', async () => {
    const exchange = issuingOnce('refused-then-outage', 4 * 60_000, rejecting())
    await resolveCoordinatedClientToken(input('refused-then-outage', exchange))
    await expect(
      resolveCoordinatedClientToken(input('refused-then-outage', exchange))
    ).rejects.toMatchObject({ code: 'invalid_credentials' })
    await expireFailureRowsOf('refused-then-outage')
    exchange.mockImplementation(failing(503))

    await expect(
      resolveCoordinatedClientToken(input('refused-then-outage', exchange))
    ).rejects.toMatchObject({ code: 'provider_unavailable' })
  })

  it('keeps the token another secret minted when a different secret is refused', async () => {
    const exchange = issuingOnce('refused-other-secret', 4 * 60_000, failing(503))
    await resolveCoordinatedClientToken(input('refused-other-secret', exchange))
    await expect(
      resolveCoordinatedClientToken(input('refused-other-secret', rejecting(), 'revoked'))
    ).rejects.toMatchObject({ code: 'invalid_credentials' })

    await expect(
      resolveCoordinatedClientToken(input('refused-other-secret', exchange))
    ).resolves.toMatchObject({ accessToken: 'refused-other-secret:token-1' })
  })

  it('keeps refusing for every worker a refusal whose code the shared row cannot store', async () => {
    const exchange = issuingOnce('consent-refresh', 4 * 60_000, async () => {
      throw new TokenServiceAccountValidationError('consent_required', 400, { step: 'mint' })
    })
    await resolveCoordinatedClientToken(input('consent-refresh', exchange))

    for (let call = 0; call < 2; call++) {
      await expect(
        resolveCoordinatedClientToken(input('consent-refresh', exchange))
      ).rejects.toBeInstanceOf(TokenServiceAccountValidationError)
    }
    expect(exchange).toHaveBeenCalledTimes(2)
    const payload: unknown = JSON.parse((await failureRowOf('consent-refresh')).decrypted)
    expect(previousBuildDecodesFailure.coordinated(payload)).toBe(true)
  })

  it('reports a fresh refusal under its own code, which the shared row cannot store', async () => {
    const exchange = issuingOnce('egress-refused', 4 * 60_000, async () => {
      throw new TokenServiceAccountValidationError('host_not_allowed', 400, { step: 'mint' })
    })
    await resolveCoordinatedClientToken(input('egress-refused', exchange))

    await expect(
      resolveCoordinatedClientToken(input('egress-refused', exchange))
    ).rejects.toMatchObject({
      code: 'host_not_allowed',
      status: 400,
      replayForMs: expect.any(Number),
    })
    expect(exchange).toHaveBeenCalledTimes(2)
  })

  it('replays a refusal the shared row cannot store as a credential to fix, never as an outage', async () => {
    const exchange = vi.fn(async (): Promise<{ accessToken: string; expiresAt: Date }> => {
      throw new TokenServiceAccountValidationError('consent_required', 400, { step: 'mint' })
    })
    await expect(
      resolveCoordinatedClientToken(input('consent-replayed', exchange))
    ).rejects.toMatchObject({ code: 'consent_required' })

    await expect(
      resolveCoordinatedClientToken(input('consent-replayed', exchange))
    ).rejects.toMatchObject({
      code: 'invalid_credentials',
      status: 400,
      replayForMs: expect.any(Number),
    })
    expect(exchange).toHaveBeenCalledOnce()
  })

  it('never serves a still-valid token to a different secret whose refresh fails', async () => {
    const exchange = issuingOnce('rotated-refresh', 4 * 60_000, failing(429))
    await resolveCoordinatedClientToken(input('rotated-refresh', exchange))

    await expect(
      resolveCoordinatedClientToken(input('rotated-refresh', exchange, 'secret-2'))
    ).rejects.toMatchObject({ code: 'provider_unavailable' })
  })

  it('retries a quick outage once under the application lock, for every waiting resolution', async () => {
    const { exchange: issue } = provider('retried')
    const exchange = vi
      .fn<CoordinatedClientTokenInput['exchange']>()
      .mockRejectedValueOnce(
        new TokenServiceAccountValidationError('provider_unavailable', 503, { step: 'mint' })
      )
      .mockImplementation(issue)

    const results = await Promise.all(
      Array.from({ length: 5 }, () => resolveCoordinatedClientToken(input('retried', exchange)))
    )

    expect(new Set(results.map((result) => result.accessToken))).toEqual(
      new Set(['retried:token-1'])
    )
    expect(exchange).toHaveBeenCalledTimes(2)
  })

  it.each([
    ['as long as the provider asks', 'throttled-90s', 90_000, 90_000],
    ['for at most five minutes', 'throttled-1h', 3_600_000, 300_000],
  ])(
    "shares a throttled exchange's Retry-After with every worker %s",
    async (_case, application, retryAfterMs, replayMs) => {
      const exchange = failing(429, retryAfterMs)
      const before = Date.now()

      await expect(
        resolveCoordinatedClientToken(input(application, exchange))
      ).rejects.toMatchObject({ code: 'provider_unavailable', status: 429 })
      await expect(
        resolveCoordinatedClientToken(input(application, exchange))
      ).rejects.toMatchObject({
        code: 'provider_unavailable',
        status: 429,
        replayForMs: expect.any(Number),
      })

      expect(exchange).toHaveBeenCalledOnce()
      const stored = await failureRowOf(application)
      expect(stored.expiresAt.getTime() - before).toBeGreaterThanOrEqual(replayMs)
      expect(stored.expiresAt.getTime() - Date.now()).toBeLessThanOrEqual(replayMs)
    }
  )

  it('replays a throttled exchange that names no Retry-After for at least a minute', async () => {
    const exchange = failing(429)
    const before = Date.now()

    await expect(
      resolveCoordinatedClientToken(input('throttled-bare', exchange))
    ).rejects.toMatchObject({ code: 'provider_unavailable', status: 429 })

    expect(exchange).toHaveBeenCalledOnce()
    expect(
      (await failureRowOf('throttled-bare')).expiresAt.getTime() - before
    ).toBeGreaterThanOrEqual(60_000)
  })

  it('backs off a throttled answer after an outage from a minute, not by the outage streak', async () => {
    const exchange = vi.fn<CoordinatedClientTokenInput['exchange']>()
    for (const status of [502, 502]) {
      exchange.mockImplementation(failing(status))
      await expect(
        resolveCoordinatedClientToken(input('outage-then-throttled', exchange))
      ).rejects.toThrow()
      await expireFailureRowsOf('outage-then-throttled')
    }
    exchange.mockImplementation(failing(429))
    const before = Date.now()

    await expect(
      resolveCoordinatedClientToken(input('outage-then-throttled', exchange))
    ).rejects.toMatchObject({ status: 429 })

    const replayMs = (await failureRowOf('outage-then-throttled')).expiresAt.getTime() - before
    expect(replayMs).toBeGreaterThanOrEqual(60_000)
    expect(replayMs).toBeLessThanOrEqual(72_000 + 2_500)
  })

  it('backs off throttling that continues for every worker longer than its first minute', async () => {
    const exchange = failing(429)
    await expect(
      resolveCoordinatedClientToken(input('throttled-twice', exchange))
    ).rejects.toThrow()
    await expireFailureRowsOf('throttled-twice')
    const before = Date.now()

    await expect(
      resolveCoordinatedClientToken(input('throttled-twice', exchange))
    ).rejects.toThrow()

    expect(
      (await failureRowOf('throttled-twice')).expiresAt.getTime() - before
    ).toBeGreaterThanOrEqual(96_000)
  })

  it.each([
    [
      'the still-valid token while its refresh is remembered failing',
      'unlocked-fallback',
      'outage',
    ],
    ['a remembered refusal', 'unlocked-refusal', 'refusal'],
  ] as const)(
    'serves %s without waiting for the application lock',
    async (_case, application, remembered) => {
      const appKey = applicationKey(NAMESPACE, [application])
      const fingerprint = sha256Json([application, 'secret-1'])
      const token = await encryptSecret(
        JSON.stringify({ accessToken: `${application}:token-1`, secretFingerprint: fingerprint })
      )
      const failure = await encryptSecret(
        JSON.stringify(
          remembered === 'outage'
            ? { code: 'provider_unavailable', status: 503, consecutiveFailures: 1 }
            : { code: 'invalid_credentials', status: 401 }
        )
      )
      await db.insert(clientCredentialToken).values([
        {
          id: appKey,
          encryptedValue: token.encrypted,
          accessTokenDigest: sha256Json(['coordinated_client_token', `${application}:token-1`]),
          expiresAt: new Date(Date.now() + 4 * 60_000),
        },
        {
          id: `${appKey}:${sha256Json(fingerprint)}`,
          encryptedValue: failure.encrypted,
          expiresAt: new Date(Date.now() + 60_000),
        },
      ])
      const { exchange } = provider(application)
      const lockHeld = createDeferred<void>()
      const release = createDeferred<void>()
      const holder = db.transaction(async (tx) => {
        await acquireAdvisoryXactLock(tx, `${NAMESPACE}_client_token`, appKey)
        lockHeld.resolve()
        await release.promise
      })

      try {
        await lockHeld.promise
        const outcome = await Promise.race([
          resolveCoordinatedClientToken(input(application, exchange)).then(
            (value) => ({ value }),
            (error: unknown) => ({ error })
          ),
          sleep(3_000).then(() => 'waited on the lock' as const),
        ])

        expect(outcome).toEqual(
          remembered === 'outage'
            ? { value: expect.objectContaining({ accessToken: `${application}:token-1` }) }
            : { error: expect.objectContaining({ code: 'invalid_credentials' }) }
        )
        expect(exchange).not.toHaveBeenCalled()
      } finally {
        release.resolve()
        await holder
      }
    }
  )

  it('backs off an outage from a few seconds, longer while it continues, never past 30 seconds', async () => {
    const exchange = failing(502)

    const replays: number[] = []
    for (let attempt = 0; attempt < 5; attempt++) {
      const before = Date.now()
      await expect(resolveCoordinatedClientToken(input('outage', exchange))).rejects.toMatchObject({
        code: 'provider_unavailable',
      })
      replays.push((await failureRowOf('outage')).expiresAt.getTime() - before)
      await expireFailureRowsOf('outage')
    }

    expect(replays[0]).toBeGreaterThanOrEqual(5_000)
    expect(replays[0]).toBeLessThanOrEqual(6_000 + 2_500)
    expect(replays[1]).toBeGreaterThanOrEqual(8_000)
    expect(Math.max(...replays)).toBeLessThanOrEqual(30_000 + 2_500)
  })

  it('starts the backoff over after the provider recovers', async () => {
    const { exchange: issue } = provider('recovered')
    const exchange = vi
      .fn<CoordinatedClientTokenInput['exchange']>()
      .mockImplementation(failing(502))
    for (let attempt = 0; attempt < 3; attempt++) {
      await expect(resolveCoordinatedClientToken(input('recovered', exchange))).rejects.toThrow()
      await expireFailureRowsOf('recovered')
    }
    exchange.mockImplementationOnce(issue)
    const { accessToken } = await resolveCoordinatedClientToken(input('recovered', exchange))
    await invalidateCoordinatedClientToken(accessToken)
    exchange.mockImplementation(failing(502))

    const before = Date.now()
    await expect(resolveCoordinatedClientToken(input('recovered', exchange))).rejects.toThrow()

    expect((await failureRowOf('recovered')).expiresAt.getTime() - before).toBeLessThanOrEqual(
      6_000 + 2_500
    )
  })
})
