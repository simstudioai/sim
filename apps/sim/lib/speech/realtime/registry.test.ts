import { resetEnvMock, setEnv } from '@sim/testing/mocks/env.mock'
import { getMockLogger } from '@sim/testing/mocks/logger.mock'
import { afterEach, describe, expect, it } from 'vitest'
import { hasSTTService, selectRealtimeSpeechAdapter } from '@/lib/speech/realtime/registry'

const EVERY = ['elevenlabs-realtime', 'openai-realtime', 'aws-transcribe']

afterEach(() => {
  resetEnvMock()
})

describe('selectRealtimeSpeechAdapter', () => {
  it('picks ElevenLabs unasked, and never OpenAI however its key is set', () => {
    setEnv({ ELEVENLABS_API_KEY: undefined, OPENAI_API_KEY: 'sk-fixture' })
    expect(hasSTTService()).toBe(false)
    setEnv({ ELEVENLABS_API_KEY: 'fixture' })
    expect(selectRealtimeSpeechAdapter(EVERY).protocol).toBe('elevenlabs-realtime')
  })

  it('refuses an app that cannot speak the chosen provider, rather than use ElevenLabs', () => {
    setEnv({
      SPEECH_TO_TEXT_PROVIDER: ' openai ',
      OPENAI_API_KEY: 'sk-fixture',
      ELEVENLABS_API_KEY: 'fixture',
    })
    expect(selectRealtimeSpeechAdapter(EVERY).protocol).toBe('openai-realtime')
    expect(() => selectRealtimeSpeechAdapter(undefined)).toThrow('Update the app')
    expect(() => selectRealtimeSpeechAdapter(['elevenlabs-realtime'])).toThrow('Update the app')
  })

  it('turns speech-to-text off for a provider it does not know', () => {
    setEnv({ SPEECH_TO_TEXT_PROVIDER: 'constructor', ELEVENLABS_API_KEY: 'fixture' })
    expect(hasSTTService()).toBe(false)
    expect(() => selectRealtimeSpeechAdapter(EVERY)).toThrow('not configured')
  })

  it('warns once of a provider it does not know, however many ask', () => {
    setEnv({ SPEECH_TO_TEXT_PROVIDER: 'whisperx', ELEVENLABS_API_KEY: 'fixture' })
    const logger = getMockLogger('RealtimeSpeech')
    logger.warn.mockClear()
    for (let i = 0; i < 3; i += 1) {
      expect(() => selectRealtimeSpeechAdapter(EVERY)).toThrow('not configured')
    }
    expect(logger.warn).toHaveBeenCalledTimes(1)
  })
})
