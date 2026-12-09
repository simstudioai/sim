import { resetEnvMock, setEnv } from '@sim/testing'
import { afterAll, describe, expect, it } from 'vitest'
import { getRotatingApiKey } from '@/lib/core/config/api-keys'

afterAll(resetEnvMock)

describe('getRotatingApiKey', () => {
  it('falls back to the single platform Fireworks key when no rotation slot is set', () => {
    setEnv({
      FIREWORKS_API_KEY_1: undefined,
      FIREWORKS_API_KEY_2: undefined,
      FIREWORKS_API_KEY_3: undefined,
      FIREWORKS_API_KEY: 'test-fireworks-platform-key',
    })

    expect(getRotatingApiKey('fireworks')).toBe('test-fireworks-platform-key')
  })
})
