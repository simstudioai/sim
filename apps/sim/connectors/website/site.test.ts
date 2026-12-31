import {
  inputValidationMock,
  inputValidationMockFns,
} from '@sim/testing/mocks/input-validation.mock'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/core/security/input-validation.server', () => inputValidationMock)

import {
  fetchRobotsText,
  parseRequestHeader,
  pathPatterns,
  resolveSite,
  siteUrl,
} from '@/connectors/website/site'

describe('website request header', () => {
  it('accepts one service header, or none', () => {
    expect(parseRequestHeader(' X-Api-Key: s3cret ')).toEqual({ 'x-api-key': 's3cret' })
    expect(parseRequestHeader('')).toEqual({})
  })

  it.each([
    ['a cookie, which is a person’s session', 'Cookie: session=abc', 'cannot be configured'],
    ['a header that rewrites the connection', 'Host: internal.example.com', 'cannot be configured'],
    ['a proxy credential', 'Proxy-Authorization: Basic abc', 'cannot be configured'],
    ['a value carrying control characters', 'X-Api-Key: abc\u0000def', 'Name: value'],
    ['a line without a name', ': value', 'Name: value'],
    ['a second header line', 'A: 1\nB: 2', 'Name: value'],
  ])('refuses %s', (_case, credential, reason) => {
    expect(() => parseRequestHeader(credential)).toThrow(reason)
  })
})

describe('website scope', () => {
  it('matches a path pattern and what sits beneath it, never a sibling sharing its prefix', () => {
    const [matches] = pathPatterns('/benefits')
    expect(matches?.('/benefits')).toBe(true)
    expect(matches?.('/benefits/medical')).toBe(true)
    expect(matches?.('/benefits-archive')).toBe(false)
    const [root] = pathPatterns('/')
    expect(root?.('/anything')).toBe(true)
    const [encoded] = pathPatterns('/café')
    expect(encoded?.('/caf%C3%A9/menu')).toBe(true)
    const [wildcard] = pathPatterns('/help/*/faq')
    expect(wildcard?.('/help/hr/faq/leave')).toBe(true)
    expect(wildcard?.('/help/faq')).toBe(false)
  })

  it('refuses a site URL carrying credentials or a non-web scheme', () => {
    expect(() => resolveSite('https://user:pass@example.com')).toThrow()
    expect(() => resolveSite('ftp://example.com')).toThrow('http or https')
    expect(resolveSite('www.Example.com/help/')).toMatchObject({
      baseUrl: 'https://www.example.com/help',
      basePath: '/help',
      hostKey: 'example.com',
    })
  })

  it('never takes an HTTPS site’s requests to plain HTTP, but follows HTTP sites up to HTTPS', () => {
    const secure = resolveSite('https://example.com')
    expect(siteUrl('http://example.com/sitemap.xml', 'https://example.com/', secure)).toBeNull()
    expect(siteUrl('/sitemap.xml', 'https://www.example.com/', secure)?.href).toBe(
      'https://www.example.com/sitemap.xml'
    )
    expect(siteUrl('https://example.com:8443/admin', 'https://example.com/', secure)).toBeNull()
    const plain = { ...secure, origin: 'http://example.com', protocol: 'http:' }
    expect(siteUrl('https://example.com/a', 'http://example.com/', plain)).not.toBeNull()
  })
})

describe('website robots.txt', () => {
  beforeEach(() => {
    inputValidationMockFns.mockSecureFetchWithValidation.mockReset()
  })

  it('parses a file that stalls at the size limit without waiting for the rest', async () => {
    const rules = `User-agent: *\n${'Disallow: /a\n'.repeat(50_000)}`.slice(0, 500 * 1024)
    const endless = new Response(
      new ReadableStream({ start: (controller) => controller.enqueue(Buffer.from(rules)) })
    )
    inputValidationMockFns.mockSecureFetchWithValidation.mockResolvedValue({
      ok: true,
      status: 200,
      headers: endless.headers,
      body: endless.body,
    })

    const text = await fetchRobotsText({ site: resolveSite('https://example.com'), headers: {} })

    expect(text?.startsWith('User-agent: *\nDisallow: /a\n')).toBe(true)
  }, 2_000)
})
