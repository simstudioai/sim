import { db } from '@sim/db'
import { clientCredentialToken } from '@sim/db/schema'
import { generateId } from '@sim/utils/id'
import { eq, like } from 'drizzle-orm'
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
  ownedKeyPrefixes,
  previousBuildDecodesFailure,
  provider,
  readStoredRow,
  rejecting,
  sha256Json,
} from '@/lib/credentials/coordinated-client-token.test-helpers'
import { verifyAndBuildServiceAccountSecret } from '@/lib/credentials/service-account-secret'

cleanUpStoredTokens()

describe('coordinated client-credentials token against shared storage', () => {
  it('exchanges once for simultaneous resolutions of one application', async () => {
    const { exchange } = provider('concurrent')

    const results = await Promise.all(
      Array.from({ length: 10 }, () => resolveCoordinatedClientToken(input('concurrent', exchange)))
    )

    expect(exchange).toHaveBeenCalledOnce()
    expect(new Set(results.map((result) => result.accessToken))).toEqual(
      new Set(['concurrent:token-1'])
    )
  })

  it('mints again for a rotated secret instead of serving the old secret its token', async () => {
    const { exchange } = provider('rotated')
    await resolveCoordinatedClientToken(input('rotated', exchange))

    const rotated = await resolveCoordinatedClientToken(input('rotated', exchange, 'secret-2'))

    expect(rotated.accessToken).toBe('rotated:token-2')
    expect(exchange).toHaveBeenCalledTimes(2)
  })

  it('keeps serving the good token after a wrong secret is rejected', async () => {
    const { exchange } = provider('wrong-secret')
    const good = await resolveCoordinatedClientToken(input('wrong-secret', exchange))

    await expect(
      resolveCoordinatedClientToken(input('wrong-secret', rejecting(), 'wrong'))
    ).rejects.toMatchObject({ code: 'invalid_credentials' })

    await expect(resolveCoordinatedClientToken(input('wrong-secret', exchange))).resolves.toEqual(
      expect.objectContaining({ accessToken: good.accessToken })
    )
    expect(exchange).toHaveBeenCalledOnce()
  })

  it('replays a rejected exchange until the failure memo expires', async () => {
    const exchange = rejecting()
    await expect(
      resolveCoordinatedClientToken(input('memo', exchange, 'revoked'))
    ).rejects.toMatchObject({ code: 'invalid_credentials' })
    const replayed = await resolveCoordinatedClientToken(input('memo', exchange, 'revoked')).catch(
      (error: unknown) => error
    )
    expect(replayed).toMatchObject({ code: 'invalid_credentials', replayForMs: expect.any(Number) })
    expect(replayed).not.toHaveProperty('retryAfterMs', expect.anything())
    expect(exchange).toHaveBeenCalledOnce()

    await db
      .update(clientCredentialToken)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(like(clientCredentialToken.id, `${applicationKey(NAMESPACE, ['memo'])}:%`))

    await expect(
      resolveCoordinatedClientToken(input('memo', exchange, 'revoked'))
    ).rejects.toMatchObject({ code: 'invalid_credentials' })
    expect(exchange).toHaveBeenCalledTimes(2)
  })

  it('reports an exchange that fails outside validation as provider_unavailable and stores nothing', async () => {
    const exchange = vi.fn(async () => {
      throw new Error('socket hang up')
    })

    await expect(resolveCoordinatedClientToken(input('network', exchange))).rejects.toMatchObject({
      code: 'provider_unavailable',
    })

    const rows = await db
      .select({ id: clientCredentialToken.id })
      .from(clientCredentialToken)
      .where(like(clientCredentialToken.id, `${applicationKey(NAMESPACE, ['network'])}%`))
    expect(rows).toEqual([])
  })

  it('mints a replacement once a provider-rejected token is invalidated', async () => {
    const { exchange } = provider('revoked')
    const first = await resolveCoordinatedClientToken(input('revoked', exchange))

    await Promise.all(
      Array.from({ length: 4 }, () => invalidateCoordinatedClientToken(first.accessToken))
    )
    const renewed = await Promise.all(
      Array.from({ length: 4 }, () => resolveCoordinatedClientToken(input('revoked', exchange)))
    )

    expect(new Set(renewed.map((result) => result.accessToken))).toEqual(
      new Set(['revoked:token-2'])
    )
    expect(exchange).toHaveBeenCalledTimes(2)
  })

  it('leaves a replacement in service when a stale token is invalidated late', async () => {
    const { exchange } = provider('late-invalidation')
    const first = await resolveCoordinatedClientToken(input('late-invalidation', exchange))
    await invalidateCoordinatedClientToken(first.accessToken)
    const replacement = await resolveCoordinatedClientToken(input('late-invalidation', exchange))

    await invalidateCoordinatedClientToken(first.accessToken)

    await expect(
      resolveCoordinatedClientToken(input('late-invalidation', exchange))
    ).resolves.toMatchObject({ accessToken: replacement.accessToken })
    expect(exchange).toHaveBeenCalledTimes(2)
  })

  it('keeps a token minted within the minimum age when a tool call reports it rejected', async () => {
    const { exchange } = provider('fresh-rejection')
    const first = await resolveCoordinatedClientToken(input('fresh-rejection', exchange))

    for (let attempt = 0; attempt < 3; attempt++) {
      await invalidateCoordinatedClientToken(first.accessToken, { minimumAgeMs: 60_000 })
      await expect(
        resolveCoordinatedClientToken(input('fresh-rejection', exchange))
      ).resolves.toMatchObject({ accessToken: first.accessToken })
    }
    expect(exchange).toHaveBeenCalledOnce()

    await db
      .update(clientCredentialToken)
      .set({ updatedAt: new Date(Date.now() - 120_000) })
      .where(eq(clientCredentialToken.id, applicationKey(NAMESPACE, ['fresh-rejection'])))
    await invalidateCoordinatedClientToken(first.accessToken, { minimumAgeMs: 60_000 })

    await expect(
      resolveCoordinatedClientToken(input('fresh-rejection', exchange))
    ).resolves.toMatchObject({ accessToken: 'fresh-rejection:token-2' })
  })

  it('sweeps failure memos once they can no longer extend a backoff', async () => {
    for (const application of ['swept', 'retained']) {
      await expect(
        resolveCoordinatedClientToken(input(application, rejecting(), 'revoked'))
      ).rejects.toMatchObject({ code: 'invalid_credentials' })
    }
    const failurePrefix = (application: string) => `${applicationKey(NAMESPACE, [application])}:`
    const expire = (application: string, agoMs: number) =>
      db
        .update(clientCredentialToken)
        .set({ expiresAt: new Date(Date.now() - agoMs) })
        .where(like(clientCredentialToken.id, `${failurePrefix(application)}%`))
    await expire('swept', 6 * 60_000)
    await expire('retained', 60_000)

    await resolveCoordinatedClientToken(input('sweeper', provider('sweeper').exchange))

    const remaining = async (application: string) =>
      db
        .select({ id: clientCredentialToken.id })
        .from(clientCredentialToken)
        .where(like(clientCredentialToken.id, `${failurePrefix(application)}%`))
    expect(await remaining('swept')).toEqual([])
    expect(await remaining('retained')).toHaveLength(1)
  })
})

describe('default token rows shared with the previous build during a rolling deploy', () => {
  /** Seeds a still-valid token and the previous build's failure memo of `status` for one secret. */
  async function seedPreviousBuildFailure(application: string, status: number) {
    const appKey = applicationKey(NAMESPACE, [application])
    const fingerprint = sha256Json([application, 'secret-1'])
    const token = await encryptSecret(
      JSON.stringify({ accessToken: 'legacy-token', secretFingerprint: fingerprint })
    )
    const failure = await encryptSecret(JSON.stringify({ code: 'provider_unavailable', status }))
    await db.insert(clientCredentialToken).values([
      {
        id: appKey,
        encryptedValue: token.encrypted,
        accessTokenDigest: sha256Json(['coordinated_client_token', 'legacy-token']),
        expiresAt: new Date(Date.now() + 4 * 60_000),
      },
      {
        id: `${appKey}:${sha256Json(fingerprint)}`,
        encryptedValue: failure.encrypted,
        expiresAt: new Date(Date.now() + 20_000),
      },
    ])
  }

  it('serves a still-valid token when the previous build remembered an outage', async () => {
    const application = 'legacy-outage'
    await seedPreviousBuildFailure(application, 503)
    const { exchange } = provider(application)

    await expect(
      resolveCoordinatedClientToken(input(application, exchange))
    ).resolves.toMatchObject({ accessToken: 'legacy-token' })
    expect(exchange).not.toHaveBeenCalled()
  })

  it('replays a refusal the previous build stored as provider_unavailable without serving the token', async () => {
    const application = 'legacy-unmapped-refusal'
    await seedPreviousBuildFailure(application, 400)
    const { exchange } = provider(application)

    await expect(resolveCoordinatedClientToken(input(application, exchange))).rejects.toMatchObject(
      { code: 'invalid_credentials', status: 400 }
    )
    expect(exchange).not.toHaveBeenCalled()
  })

  it('stores every outage and throttled answer as a failure the previous build reads', async () => {
    for (const [application, exchange] of [
      ['legacy-readable-outage', failing(502)],
      ['legacy-readable-throttle', failing(429, 60_000)],
    ] as const) {
      await expect(resolveCoordinatedClientToken(input(application, exchange))).rejects.toThrow()

      const stored = await failureRowOf(application)
      const payload: unknown = JSON.parse(stored.decrypted)
      expect(previousBuildDecodesFailure.coordinated(payload)).toBe(true)
      expect(previousBuildDecodesFailure.vantaBeforeCoordination(payload)).toBe(true)
      expect(stored.accessTokenDigest).toBeNull()
    }
  })

  it('stores tokens and refusals under the ids, digest, and payloads the previous build used', async () => {
    const application = ['legacy.myshopify.com', 'legacy-client']
    const appKey = applicationKey(NAMESPACE, application)
    const fingerprint = (secret: string) => sha256Json([...application, secret])
    const shopify = (clientSecret: string, exchange: CoordinatedClientTokenInput['exchange']) => ({
      namespace: NAMESPACE,
      application,
      clientSecret,
      step: 'mint',
      exchange,
    })

    const { accessToken } = await resolveCoordinatedClientToken(
      shopify('secret-1', provider('legacy-default').exchange)
    )
    const minted = await readStoredRow(appKey)
    expect(minted.decrypted).toBe(
      JSON.stringify({ accessToken, secretFingerprint: fingerprint('secret-1') })
    )
    expect(minted.accessTokenDigest).toBe(sha256Json(['coordinated_client_token', accessToken]))

    await invalidateCoordinatedClientToken(accessToken)
    expect((await readStoredRow(appKey)).expiresAt.getTime()).toBe(0)

    await expect(
      resolveCoordinatedClientToken(shopify('revoked', rejecting()))
    ).rejects.toMatchObject({ code: 'invalid_credentials' })
    const refusal = await readStoredRow(`${appKey}:${sha256Json(fingerprint('revoked'))}`)
    expect(refusal.decrypted).toBe(JSON.stringify({ code: 'invalid_credentials', status: 401 }))
  })
})

describe('saving a Shopify client-credentials credential', () => {
  const shop = `fixture-${generateId().slice(0, 8)}.myshopify.com`
  const clientId = `client-${generateId()}`
  ownedKeyPrefixes.add(applicationKey('shopify', [shop, clientId]))

  it('recovers when the shared token was revoked before it expired', async () => {
    const active = new Set<string>()
    let issued = 0
    vi.stubGlobal('fetch', async (url: string | URL | Request, init?: RequestInit) => {
      const target = new URL(typeof url === 'string' || url instanceof URL ? url : url.url)
      if (target.host !== shop) throw new Error('Unexpected provider target')
      if (target.pathname === '/admin/oauth/access_token') {
        issued++
        const token = `shpca_${issued}`
        active.add(token)
        return Response.json({ access_token: token, scope: 'read_products', expires_in: 86399 })
      }
      const token = new Headers(init?.headers).get('x-shopify-access-token') ?? ''
      if (!active.has(token)) {
        return Response.json({ errors: '[API] Invalid API key or access token' }, { status: 401 })
      }
      return Response.json({ data: { shop: { name: 'Fixture', myshopifyDomain: shop } } })
    })
    const fields = {
      authMethod: 'client_credentials',
      clientId,
      clientSecret: 'shopify-secret',
      domain: shop,
    }
    await verifyAndBuildServiceAccountSecret('shopify-service-account', fields)
    active.clear()

    await expect(
      verifyAndBuildServiceAccountSecret('shopify-service-account', fields)
    ).resolves.toMatchObject({ providerId: 'shopify-service-account' })
    expect(issued).toBe(2)
  })
})
