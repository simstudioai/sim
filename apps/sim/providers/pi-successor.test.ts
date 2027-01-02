import { envFlagsMockFns, resetEnvFlagsMock, resetEnvMock, setEnv } from '@sim/testing'
import { afterEach, describe, expect, it } from 'vitest'
import { getPiModelSuccessor } from '@/providers/pi-successor'

afterEach(() => {
  resetEnvMock()
  resetEnvFlagsMock()
})

describe('getPiModelSuccessor', () => {
  it("runs a retired model on its catalog successor when Pi's catalog lists it", () => {
    expect(getPiModelSuccessor('claude-opus-4-1')).toBe('claude-opus-5-6')
  })

  it('keeps the configured model when the deployment blocks the successor', () => {
    setEnv({ BLACKLISTED_MODELS: 'claude-opus-5-6' })
    expect(getPiModelSuccessor('claude-opus-4-1')).toBeUndefined()
    setEnv({ BLACKLISTED_MODELS: '' })
    envFlagsMockFns.getAllowedModelProvidersFromEnv.mockReturnValue(['openai'])
    expect(getPiModelSuccessor('claude-opus-4-1')).toBeUndefined()
  })
})
