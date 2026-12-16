import { describe, expect, it } from 'vitest'
import { parseSpeechSession } from './allowlist'
import { transcribeStreamingHost } from './hosts'
import type { SpeechProtocol } from './types'

describe('parseSpeechSession', () => {
  it.each<[SpeechProtocol, string, boolean]>([
    ['elevenlabs-realtime', 'wss://api.elevenlabs.io/v1/speech-to-text/realtime?token=t', true],
    ['elevenlabs-realtime', 'ws://api.elevenlabs.io/', false],
    ['elevenlabs-realtime', 'wss://evil-elevenlabs.io/', false],
    ['elevenlabs-realtime', 'wss://api.elevenlabs.io.evil.example/', false],
    ['elevenlabs-realtime', 'wss://api.openai.com/v1/realtime', false],
    ['openai-realtime', 'wss://api.openai.com/v1/realtime?intent=transcription', true],
    ['openai-realtime', 'wss://api.openai.com:8443/v1/realtime', false],
    ['openai-realtime', 'wss://realtime.api.openai.com.evil.example/', false],
    ['openai-realtime', 'wss://user:pass@api.openai.com/v1/realtime', false],
    [
      'aws-transcribe',
      'wss://transcribestreaming.us-east-1.amazonaws.com:8443/stream-transcription-websocket',
      true,
    ],
    [
      'aws-transcribe',
      'wss://transcribestreaming.us-gov-west-1.amazonaws.com:8443/stream-transcription-websocket',
      true,
    ],
    [
      'aws-transcribe',
      'wss://transcribestreaming.ap-southeast-2.amazonaws.com/stream-transcription-websocket',
      true,
    ],
    ['aws-transcribe', 'wss://transcribestreaming.us-east-1.amazonaws.com:9999/', false],
    ['aws-transcribe', 'wss://evil.transcribestreaming.us-east-1.amazonaws.com:8443/', false],
    [
      'aws-transcribe',
      'wss://transcribestreaming.us-east-1.amazonaws.com.evil.example:8443/',
      false,
    ],
    ['aws-transcribe', 'wss://s3.us-east-1.amazonaws.com:8443/', false],
  ])('%s to %s: %s', (protocol, url, allowed) => {
    const shape =
      protocol === 'openai-realtime'
        ? { sampleRate: 24_000, subprotocols: ['realtime', 'openai-insecure-api-key.ek'] }
        : { sampleRate: 16_000 }
    const session = { protocol, url, maxDurationMs: 60_000, ...shape }
    expect(parseSpeechSession(session)).toEqual(allowed ? session : null)
  })

  it('refuses a protocol it does not know', () => {
    const protocol = 'deepgram' as SpeechProtocol
    const session = {
      protocol,
      url: 'wss://api.elevenlabs.io/',
      sampleRate: 16_000,
      maxDurationMs: 1,
    }
    expect(parseSpeechSession(session)).toBeNull()
  })
})

it('refuses a session whose shape is not its protocol’s', () => {
  const url = 'wss://api.openai.com/v1/realtime?intent=transcription'
  const openai = { protocol: 'openai-realtime', url, maxDurationMs: 60_000 }
  expect(parseSpeechSession({ ...openai, sampleRate: 24_000 })).toBeNull()
  expect(
    parseSpeechSession({ ...openai, sampleRate: 16_000, subprotocols: ['realtime'] })
  ).toBeNull()
  const elevenlabs = {
    protocol: 'elevenlabs-realtime',
    url: 'wss://api.elevenlabs.io/',
    sampleRate: 16_000,
  }
  expect(parseSpeechSession({ ...elevenlabs, maxDurationMs: 0 })).toBeNull()
  expect(parseSpeechSession({ ...elevenlabs, maxDurationMs: 1, subprotocols: ['x'] })).toBeNull()
})

describe('transcribeStreamingHost', () => {
  it('names a Region’s host, and nothing for what is no Region name', () => {
    expect(transcribeStreamingHost('us-gov-west-1')).toBe(
      'transcribestreaming.us-gov-west-1.amazonaws.com'
    )
    for (const region of [
      'evil.example.com/x',
      'us-east-1.evil',
      'US-EAST-1',
      'us-east-1:443',
      'cn-north-1',
      'us-iso-east-1',
    ]) {
      expect(transcribeStreamingHost(region)).toBeNull()
    }
  })
})
