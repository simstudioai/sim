import { describe, expect, it } from 'vitest'
import { normalizeLookerInstanceUrl } from '@/lib/looker/instance-url'

describe('normalizeLookerInstanceUrl', () => {
  it('keeps a non-default API port, which older Looker instances serve the API on', () => {
    expect(normalizeLookerInstanceUrl('acme.looker.com:19999')).toBe(
      'https://acme.looker.com:19999'
    )
  })

  it('reduces a pasted API or page URL to the origin the API hangs off', () => {
    expect(normalizeLookerInstanceUrl('https://acme.cloud.looker.com/api/4.0/')).toBe(
      'https://acme.cloud.looker.com'
    )
    expect(normalizeLookerInstanceUrl('https://acme.cloud.looker.com/dashboards/7?a=b#c')).toBe(
      'https://acme.cloud.looker.com'
    )
  })

  it.each([
    [
      'plain http, which would send the client secret in the clear',
      'http://acme.looker.com',
      'Enter the HTTPS address of your Looker instance',
    ],
    [
      'credentials that move the request to another host',
      'https://acme.looker.com@evil.test',
      'credentials in URL',
    ],
    ['a protocol-relative URL', '//evil.test', 'protocol-relative URL'],
    ['a non-http scheme', 'javascript:alert(1)', 'http(s) only'],
  ])('refuses %s', (_case, value, message) => {
    expect(() => normalizeLookerInstanceUrl(value)).toThrow(message)
  })
})
