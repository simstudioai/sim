import { readTestRedisUrl } from '@sim/db/testing/test-infrastructure'
import { generateId } from '@sim/utils/id'
import Redis from 'ioredis'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

const fixture = vi.hoisted(() => ({
  client: undefined as Redis | undefined,
  policy: undefined as string | undefined,
}))
vi.mock('@/lib/core/config/redis', () => ({ getRedisClient: () => fixture.client }))
vi.mock('@/lib/core/config/env', () => ({
  env: {
    get OUTBOUND_REQUEST_LIMITS() {
      return fixture.policy
    },
  },
}))

import { waitForOutboundAdmission } from '@/lib/core/network/admission.server'
import { runWithOutboundOrganization } from '@/lib/core/network/context.server'

describe('organization outbound admission with real Redis', () => {
  const origin = 'https://gitlab.fixture.test'
  let client: Redis
  beforeAll(async () => {
    client = new Redis(readTestRedisUrl(), { lazyConnect: true, maxRetriesPerRequest: 0 })
    await client.connect()
    fixture.client = client
  })
  afterEach(() => {
    fixture.policy = undefined
    fixture.client = client
  })
  afterAll(async () => {
    await client.quit()
  })

  it('shares a paced budget across concurrent callers and paths, without sharing other organizations', async () => {
    const org = generateId()
    const other = generateId()
    fixture.policy = JSON.stringify([
      { organizationId: org, origin, requestsPerMinute: 600 },
      { organizationId: other, origin, requestsPerMinute: 600 },
    ])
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
      waitForOutboundAdmission(origin, AbortSignal.timeout(80))
    )
  })

  it('cancels queued requests and fails closed when admission storage is unavailable', async () => {
    const org = generateId()
    fixture.policy = JSON.stringify([{ organizationId: org, origin, requestsPerMinute: 1 }])
    await runWithOutboundOrganization(org, () => waitForOutboundAdmission(origin))
    await expect(
      runWithOutboundOrganization(org, () =>
        waitForOutboundAdmission(origin, AbortSignal.timeout(30))
      )
    ).rejects.toThrow()
    fixture.client = undefined
    await expect(
      runWithOutboundOrganization(org, () => waitForOutboundAdmission(origin))
    ).rejects.toThrow()
  })

  it('requires canonical organization scope only for configured destinations and rejects malformed policies', async () => {
    await waitForOutboundAdmission(origin)
    fixture.policy = JSON.stringify([
      { organizationId: generateId(), origin, requestsPerMinute: 60 },
    ])
    await expect(waitForOutboundAdmission(origin)).rejects.toThrow()
    await waitForOutboundAdmission('https://unconfigured.fixture.test')
    await runWithOutboundOrganization(null, () => waitForOutboundAdmission(origin))
    fixture.policy = '[{"requestsPerMinute":0}]'
    await expect(waitForOutboundAdmission(origin)).rejects.toThrow()
  })
})
