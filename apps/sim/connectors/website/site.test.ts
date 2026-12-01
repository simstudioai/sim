import { describe, expect, it } from 'vitest'
import { parseRequestHeaders, pathPatterns, resolveSite } from '@/connectors/website/site'

describe('website request headers', () => {
  it('accepts up to two service headers', () => {
    expect(
      parseRequestHeaders('CF-Access-Client-Id: abc.access\nCF-Access-Client-Secret: s3cret')
    ).toEqual({ 'cf-access-client-id': 'abc.access', 'cf-access-client-secret': 's3cret' })
    expect(parseRequestHeaders('')).toEqual({})
  })

  it.each([
    ['a cookie, which is a person’s session', 'Cookie: session=abc', 'cannot be configured'],
    ['a header that rewrites the connection', 'Host: internal.example.com', 'cannot be configured'],
    ['a proxy credential', 'Proxy-Authorization: Basic abc', 'cannot be configured'],
    ['a value carrying control characters', 'X-Api-Key: abc\u0000def', 'Name: value'],
    ['a line without a name', ': value', 'Name: value'],
    ['more than two headers', 'A: 1\nB: 2\nC: 3', 'at most 2'],
    ['a repeated header', 'X-Key: 1\nx-key: 2', 'configured twice'],
  ])('refuses %s', (_case, credential, reason) => {
    expect(() => parseRequestHeaders(credential)).toThrow(reason)
  })
})

describe('website scope', () => {
  it('matches a path pattern and what sits beneath it, never a sibling sharing its prefix', () => {
    const [matches] = pathPatterns('/benefits')
    expect(matches?.('/benefits')).toBe(true)
    expect(matches?.('/benefits/medical')).toBe(true)
    expect(matches?.('/benefits-archive')).toBe(false)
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
})
