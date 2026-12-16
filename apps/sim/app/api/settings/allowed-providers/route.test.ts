import { createMockRequest, envFlagsMockFns, resetEnvFlagsMock } from '@sim/testing'
import { authMockFns } from '@sim/testing/mocks/auth.mock'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { getAllowedProvidersContract } from '@/lib/api/contracts/common'
import { GET } from '@/app/api/settings/allowed-providers/route'

async function readHiddenProviders(): Promise<string[]> {
  const response = await GET(
    createMockRequest(
      'GET',
      undefined,
      undefined,
      'http://localhost/api/settings/allowed-providers'
    ),
    {}
  )
  expect(response.status).toBe(200)
  return getAllowedProvidersContract.response.schema.parse(await response.json())
    .blacklistedProviders
}

describe('allowed providers response', () => {
  beforeEach(() => {
    authMockFns.mockGetSession.mockResolvedValue({
      user: { id: 'user-1' },
      session: { id: 'session-1' },
    })
  })

  afterEach(() => {
    resetEnvFlagsMock()
  })

  it('tells the browser every provider ALLOWED_MODEL_PROVIDERS leaves out', async () => {
    envFlagsMockFns.getAllowedModelProvidersFromEnv.mockReturnValue(['bedrock'])
    const hidden = await readHiddenProviders()
    expect(hidden).toEqual(
      expect.arrayContaining(['anthropic', 'openai', 'ollama', 'cohere', 'falai'])
    )
    expect(hidden).not.toContain('bedrock')
  })

  it('lists only blacklisted providers when no allowlist is set', async () => {
    envFlagsMockFns.getBlacklistedProvidersFromEnv.mockReturnValue(['openai'])
    expect(await readHiddenProviders()).toEqual(['openai'])
  })
})
