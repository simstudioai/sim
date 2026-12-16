/**
 * The root handler with no website to ask; the cases that reach a website run against a real
 * loopback one in `route.integration.ts`.
 */

import { resetEnvMock, setEnv } from '@sim/testing/mocks/env.mock'
import { resetEnvFlagsMock, setEnvFlags } from '@sim/testing/mocks/env-flags.mock'
import { NextRequest } from 'next/server'
import { afterEach, describe, expect, it } from 'vitest'
import { GET } from '@/app/route'

afterEach(() => {
  resetEnvFlagsMock()
  resetEnvMock()
})

describe('GET /', () => {
  it('sends visitors to sign-in while the website origin is unset or empty (landing disabled)', async () => {
    setEnvFlags({ isHosted: true })
    for (const origin of [undefined, '']) {
      setEnv({ LANDING_INTERNAL_ORIGIN: origin })
      const response = await GET(new NextRequest('https://www.sim.test/'), {})
      expect(response.status).toBe(307)
      expect(response.headers.get('location')).toBe('/login')
    }
  })
})
