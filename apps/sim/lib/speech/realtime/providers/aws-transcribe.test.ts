import { resetEnvMock, setEnv } from '@sim/testing/mocks/env.mock'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { awsTranscribeSpeechAdapter } from '@/lib/speech/realtime/providers/aws-transcribe'

const request = {
  purpose: 'meeting',
  maxMs: 900_000,
  userId: 'user-1',
} as const

beforeEach(() => {
  // Documentation's example keys: the URL is signed, never sent.
  vi.stubEnv('AWS_ACCESS_KEY_ID', 'AKIAIOSFODNN7EXAMPLE')
  vi.stubEnv('AWS_SECRET_ACCESS_KEY', 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY')
  vi.stubEnv('AWS_SESSION_TOKEN', '')
})

afterEach(() => {
  resetEnvMock()
})

async function presign(region: Record<string, string | undefined>, diarize = false) {
  setEnv({ SPEECH_TO_TEXT_PROVIDER: 'aws-transcribe', AWS_BEDROCK_REGION: undefined, ...region })
  const session = await awsTranscribeSpeechAdapter.createSession({ ...request, diarize })
  return new URL(session.url)
}

describe('Amazon Transcribe presigning', () => {
  it('signs the streaming URL on port 8443 for the Region, with what the stream needs', async () => {
    const url = await presign({ AWS_TRANSCRIBE_REGION: 'us-east-1' }, true)
    expect(url.protocol).toBe('wss:')
    expect(url.host).toBe('transcribestreaming.us-east-1.amazonaws.com:8443')
    expect(url.pathname).toBe('/stream-transcription-websocket')
    const query = Object.fromEntries(url.searchParams)
    expect(query).toMatchObject({
      'language-code': 'en-US',
      'media-encoding': 'pcm',
      'sample-rate': '16000',
      'show-speaker-label': 'true',
      'X-Amz-Algorithm': 'AWS4-HMAC-SHA256',
      'X-Amz-Expires': '300',
      'X-Amz-SignedHeaders': 'host',
    })
    expect(query['X-Amz-Credential']).toMatch(
      /^AKIAIOSFODNN7EXAMPLE\/\d{8}\/us-east-1\/transcribe\/aws4_request$/
    )
    expect(query['X-Amz-Signature']).toMatch(/^[0-9a-f]{64}$/)
  })

  it('reaches GovCloud from a GovCloud deployment with no Region of its own', async () => {
    const url = await presign({ AWS_TRANSCRIBE_REGION: undefined, AWS_REGION: 'us-gov-west-1' })
    expect(url.host).toBe('transcribestreaming.us-gov-west-1.amazonaws.com:8443')
    expect(url.searchParams.get('X-Amz-Credential')).toContain('/us-gov-west-1/transcribe/')
    expect(url.searchParams.has('show-speaker-label')).toBe(false)
  })

  it('refuses a Region that is no Region name rather than sign for its host', async () => {
    await expect(presign({ AWS_TRANSCRIBE_REGION: 'evil.example.com/x' })).rejects.toThrow(
      'not configured'
    )
  })
})
