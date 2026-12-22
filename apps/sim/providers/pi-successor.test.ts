import { envFlagsMockFns, resetEnvFlagsMock, resetEnvMock, setEnv } from '@sim/testing'
import { afterEach, describe, expect, it } from 'vitest'
import { getPiModelSuccessor } from '@/providers/pi-successor'

afterEach(() => {
  resetEnvMock()
  resetEnvFlagsMock()
})

describe('getPiModelSuccessor', () => {
  it("runs a retired model on its successor's stand-in when Pi's catalog lacks the successor", () => {
    expect(getPiModelSuccessor('claude-opus-4-1')).toBe('claude-opus-5-5')
  })

  it('skips a blacklisted successor for its stand-in instead of throwing', () => {
    setEnv({ BLACKLISTED_MODELS: 'claude-opus-5-6' })
    expect(getPiModelSuccessor('claude-opus-4-1')).toBe('claude-opus-5-5')
  })

  it('keeps the configured model when the deployment blocks every candidate', () => {
    setEnv({ BLACKLISTED_MODELS: 'claude-opus-5-6,claude-opus-5-5' })
    expect(getPiModelSuccessor('claude-opus-4-1')).toBeUndefined()
    setEnv({ BLACKLISTED_MODELS: '' })
    envFlagsMockFns.getAllowedModelProvidersFromEnv.mockReturnValue(['openai'])
    expect(getPiModelSuccessor('claude-opus-4-1')).toBeUndefined()
  })
})
