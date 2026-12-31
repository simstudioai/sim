import { getCACertificates, setDefaultCACertificates } from 'node:tls'
import { readTestRedisUrl } from '@sim/db/testing/test-infrastructure'
import { envMock, setEnv } from '@sim/testing/mocks/env.mock'
import { networkConfigMock, networkConfigMockFns } from '@sim/testing/mocks/network-config.mock'
import { generateId } from '@sim/utils/id'
import Redis from 'ioredis'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

const fixture = vi.hoisted(() => ({
  client: undefined as Redis | undefined,
}))
vi.mock('@/lib/core/config/redis', () => ({ getRedisClient: () => fixture.client }))
vi.mock('@/lib/core/network/config.server', () => networkConfigMock)
vi.mock('@/lib/core/config/env', () => envMock)

import { waitForOutboundAdmission } from '@/lib/core/network/admission.server'
import { runWithOutboundOrganization } from '@/lib/core/network/context.server'
import { startGatewayTlsFixture } from '@/lib/core/network/gateway-tls.test-helpers'
import {
  createPinnedFetchWithDispatcher,
  secureFetchWithPinnedIP,
} from '@/lib/core/security/input-validation.server'

/**
 * Thirty seconds between requests. At one request a minute the wait is as long as the longest queue
 * time admission allows, so a second request may be refused at once instead of queued.
 */
const QUEUED_REQUESTS_PER_MINUTE = 2

describe('organization outbound admission with real Redis', () => {
  const origin = 'https://gitlab.fixture.test'
  let client: Redis
  beforeAll(async () => {
    client = new Redis(readTestRedisUrl(), { lazyConnect: true, maxRetriesPerRequest: 0 })
    await client.connect()
    fixture.client = client
  })
  afterEach(() => {
    setEnv({ OUTBOUND_REQUEST_LIMITS: undefined })
    fixture.client = client
  })
  afterAll(async () => {
    await client.quit()
  })

  it('shares a paced budget across concurrent callers and paths, without sharing other organizations', async () => {
    const org = generateId()
    const other = generateId()
    setEnv({
      OUTBOUND_REQUEST_LIMITS: JSON.stringify([
        { organizationId: org, origin, requestsPerMinute: 600 },
        { organizationId: other, origin, requestsPerMinute: 1 },
      ]),
    })
    const started = Date.now()
    const arrivals = await Promise.all(
      Array.from({ length: 8 }, (_, i) =>
        runWithOutboundOrganization(org, async () => {
          await waitForOutboundAdmission(
            `${origin}/api/v4/projects/${i}`,
            AbortSignal.timeout(5000)
          )
          return Date.now()
        })
      )
    )
    expect(Math.max(...arrivals) - started).toBeGreaterThanOrEqual(690)
    await runWithOutboundOrganization(other, () =>
      waitForOutboundAdmission(origin, AbortSignal.timeout(2000))
    )
  })

  it('cancels queued requests and fails closed when admission storage is unavailable', async () => {
    const org = generateId()
    setEnv({
      OUTBOUND_REQUEST_LIMITS: JSON.stringify([
        { organizationId: org, origin, requestsPerMinute: QUEUED_REQUESTS_PER_MINUTE },
      ]),
    })
    await runWithOutboundOrganization(org, () => waitForOutboundAdmission(origin))
    await expect(
      runWithOutboundOrganization(org, () =>
        waitForOutboundAdmission(origin, AbortSignal.timeout(30))
      )
    ).rejects.toMatchObject({ name: 'TimeoutError' })
    fixture.client = undefined
    await expect(
      runWithOutboundOrganization(org, () => waitForOutboundAdmission(origin))
    ).rejects.toThrow()
  })

  it('requires canonical organization scope only for configured destinations and rejects malformed policies', async () => {
    await waitForOutboundAdmission(origin)
    setEnv({
      OUTBOUND_REQUEST_LIMITS: JSON.stringify([
        { organizationId: generateId(), origin, requestsPerMinute: 60 },
      ]),
    })
    await expect(waitForOutboundAdmission(origin)).rejects.toThrow()
    await waitForOutboundAdmission('https://unconfigured.fixture.test')
    await runWithOutboundOrganization(null, () => waitForOutboundAdmission(origin))
    setEnv({ OUTBOUND_REQUEST_LIMITS: '[{"requestsPerMinute":0}]' })
    await expect(waitForOutboundAdmission(origin)).rejects.toThrow()
  })

  it('charges both guarded transports before transmitting over real TLS', async () => {
    const tls = await startGatewayTlsFixture(['fixture-token'])
    const trust = getCACertificates('default')
    const org = generateId()
    const target = 'https://origin.invalid'
    const pooled = createPinnedFetchWithDispatcher('1.1.1.1', { profile: 'selfHostedService' })
    setDefaultCACertificates([...trust, tls.cert])
    networkConfigMockFns.mockResolveOutboundRoute.mockResolvedValue({
      kind: 'gateway',
      gateway: {
        id: org,
        organizationId: org,
        url: `https://127.0.0.1:${tls.proxyPort}`,
        servername: 'gateway.invalid',
        token: 'fixture-token',
        ca: tls.cert,
      },
    })
    setEnv({
      OUTBOUND_REQUEST_LIMITS: JSON.stringify([
        {
          organizationId: org,
          origin: target,
          requestsPerMinute: QUEUED_REQUESTS_PER_MINUTE,
        },
      ]),
    })
    try {
      await runWithOutboundOrganization(org, async () => {
        const response = await secureFetchWithPinnedIP(target, '1.1.1.1', {
          profile: 'selfHostedService',
          signal: AbortSignal.timeout(5000),
        })
        expect(await response.text()).toBe('tls reached')
        await expect(
          pooled.fetch(target, { signal: AbortSignal.timeout(100) })
        ).rejects.toMatchObject({ name: 'TimeoutError' })
      })
      expect(tls.origin.requests).toBe(1)
    } finally {
      await pooled.dispatcher.destroy()
      await tls.close()
      setDefaultCACertificates(trust)
      networkConfigMockFns.mockResolveOutboundRoute.mockResolvedValue({ kind: 'direct' })
    }
  })
})
