import { afterEach, describe, expect, it, vi } from 'vitest'

await vi.hoisted(async () => {
  const { setEnv } = await import('@sim/testing/mocks/env.mock')
  setEnv({
    NEXT_PUBLIC_APP_URL: 'https://example.com',
    NEXT_PUBLIC_SOCKET_URL: 'https://socket.example.com',
    OLLAMA_URL: 'http://localhost:11434',
    S3_BUCKET_NAME: 'test-bucket',
    AWS_REGION: 'us-east-1',
    S3_KB_BUCKET_NAME: 'test-kb-bucket',
    S3_CHAT_BUCKET_NAME: 'test-chat-bucket',
    S3_ENDPOINT: 'https://s3.de.io.cloud.ovh.net',
    S3_FORCE_PATH_STYLE: undefined,
  })
})

import { setEnv } from '@sim/testing/mocks/env.mock'
import {
  buildCSPString,
  generateRuntimeChatEmbedCSP,
  generateRuntimeCSP,
  getMainCSPPolicy,
} from './csp'

describe('buildCSPString', () => {
  it('drops empty directives and blank sources', () => {
    const result = buildCSPString({
      'default-src': ["'self'", '', '  ', 'https://example.com'],
      'script-src': [],
    })

    expect(result).toContain("default-src 'self' https://example.com")
    expect(result).not.toContain('script-src')
    expect(result).not.toMatch(/\s{2,}/)
  })
})

function directiveSources(policy: string, name: string): string[] {
  const directive = policy.split('; ').find((d) => d.startsWith(`${name} `)) ?? ''
  return directive.split(' ').slice(1)
}

function connectSources(policy: string): string[] {
  return directiveSources(policy, 'connect-src')
}

describe('getMainCSPPolicy', () => {
  it('allows direct uploads to the build-time S3_ENDPOINT', () => {
    const sources = connectSources(getMainCSPPolicy())
    expect(sources).toContain('https://s3.de.io.cloud.ovh.net')
    expect(sources).toContain('https://*.s3.de.io.cloud.ovh.net')
  })

  it('keeps the restrictive security directives', () => {
    const policy = getMainCSPPolicy()

    expect(policy).toContain("default-src 'self'")
    expect(policy).toContain("object-src 'none'")
    expect(policy).toContain("frame-ancestors 'self'")
    expect(policy).toContain("form-action 'self'")
    expect(policy).toContain("base-uri 'self'")
  })
})

describe('generateRuntimeCSP', () => {
  it('adds the runtime app and socket (with WebSocket variant) origins', () => {
    const csp = generateRuntimeCSP()

    expect(csp).toContain('https://example.com')
    expect(csp).toContain('https://socket.example.com')
    expect(csp).toContain('wss://socket.example.com')
  })

  it('should allow blob URLs for iframe-based PDF previews', () => {
    const frameSrcDirective = generateRuntimeCSP()
      .split('; ')
      .find((directive) => directive.startsWith('frame-src '))

    expect(frameSrcDirective).toContain('blob:')
  })
})

describe('generateRuntimeCSP S3_ENDPOINT sources', () => {
  afterEach(() => {
    setEnv({ S3_ENDPOINT: 'https://s3.de.io.cloud.ovh.net', S3_FORCE_PATH_STYLE: undefined })
  })

  it('allows the endpoint and its bucket subdomains for virtual-hosted addressing', () => {
    setEnv({ S3_ENDPOINT: 'https://acct.r2.cloudflarestorage.com/' })
    const sources = connectSources(generateRuntimeCSP())
    expect(sources).toContain('https://acct.r2.cloudflarestorage.com')
    expect(sources).toContain('https://*.acct.r2.cloudflarestorage.com')
  })

  it('keeps a non-default port and drops the bucket wildcard under S3_FORCE_PATH_STYLE', () => {
    setEnv({ S3_ENDPOINT: 'https://minio.example.com:9000', S3_FORCE_PATH_STYLE: 'true' })
    const sources = connectSources(generateRuntimeCSP())
    expect(sources).toContain('https://minio.example.com:9000')
    expect(sources.some((s) => s.includes('*.minio.example.com'))).toBe(false)
  })

  it('does not build a wildcard over an IP endpoint, which is always path-style', () => {
    setEnv({ S3_ENDPOINT: 'http://10.0.0.5:9000' })
    const sources = connectSources(generateRuntimeCSP())
    expect(sources).toContain('http://10.0.0.5:9000')
    expect(sources.some((s) => s.includes('*.10.0.0.5'))).toBe(false)
  })

  it('ignores an endpoint without an http(s) scheme instead of emitting a broken source', () => {
    setEnv({ S3_ENDPOINT: 'minio.example.com:9000' })
    const csp = generateRuntimeCSP()
    expect(csp).not.toContain('minio.example.com')
    expect(connectSources(csp)).toContain("'self'")
  })
})

describe('generateRuntimeChatEmbedCSP', () => {
  it('allows embedding and Office.js without relaxing object-src or base-uri', () => {
    const policy = generateRuntimeChatEmbedCSP()
    expect(policy).toContain('frame-ancestors *')
    expect(directiveSources(policy, 'script-src')).toContain('https://appsforoffice.microsoft.com')
    expect(connectSources(policy)).toContain('https://appsforoffice.microsoft.com')
    expect(connectSources(policy)).toContain('https://socket.example.com')
    expect(policy).toContain("object-src 'none'")
    expect(policy).toContain("base-uri 'self'")
  })
})

describe('generateRuntimeCSP speech-to-text sources', () => {
  afterEach(() => {
    setEnv({ SPEECH_TO_TEXT_PROVIDER: undefined, AWS_TRANSCRIBE_REGION: undefined })
  })

  it('lets the browser reach the Transcribe Region the deployment uses', () => {
    setEnv({ SPEECH_TO_TEXT_PROVIDER: 'aws-transcribe', AWS_TRANSCRIBE_REGION: 'us-gov-west-1' })
    expect(generateRuntimeCSP()).toContain(
      'wss://transcribestreaming.us-gov-west-1.amazonaws.com:8443'
    )
  })

  it('lets the browser reach OpenAI only when the deployment chose it', () => {
    expect(generateRuntimeCSP()).not.toContain('wss://api.openai.com')
    setEnv({ SPEECH_TO_TEXT_PROVIDER: ' openai ' })
    expect(generateRuntimeCSP()).toContain('wss://api.openai.com')
  })

  it('adds nothing for a Region that is no Region name', () => {
    setEnv({ SPEECH_TO_TEXT_PROVIDER: 'aws-transcribe', AWS_TRANSCRIBE_REGION: 'x.evil.com *' })
    expect(generateRuntimeCSP()).not.toContain('transcribestreaming')
  })
})

describe('PostHog edge origin', () => {
  afterEach(() => {
    setEnv({ NEXT_PUBLIC_POSTHOG_HOST: undefined })
  })

  it('lets pages and chat embeds send to and load scripts from the edge origin', () => {
    setEnv({ NEXT_PUBLIC_POSTHOG_HOST: 'https://e.example.com/' })
    for (const policy of [generateRuntimeCSP(), generateRuntimeChatEmbedCSP()]) {
      expect(connectSources(policy)).toContain('https://e.example.com')
      expect(directiveSources(policy, 'script-src')).toContain('https://e.example.com')
    }
  })

  it('adds no source for a value that is not an http(s) origin', () => {
    for (const value of ['e.example.com', 'javascript:alert(1)', '*', 'https://e.example.com/ph']) {
      setEnv({ NEXT_PUBLIC_POSTHOG_HOST: value })
      const policy = generateRuntimeCSP()
      expect(policy).not.toContain('e.example.com')
      expect(policy).not.toContain('javascript:')
      expect(directiveSources(policy, 'script-src')).not.toContain('*')
    }
  })
})
