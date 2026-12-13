import { describe, expect, it } from 'vitest'
import { parseOriginList } from './url'

describe('parseOriginList', () => {
  it('parses comma-separated origins and normalizes them', () => {
    expect(parseOriginList('https://a.example.com, https://b.example.com/path')).toEqual([
      'https://a.example.com',
      'https://b.example.com',
    ])
  })

  it('dedupes equal origins after normalization', () => {
    expect(
      parseOriginList('https://a.example.com,https://a.example.com/foo,https://a.example.com')
    ).toEqual(['https://a.example.com'])
  })

  it('drops invalid entries and reports them via the callback', () => {
    const invalid: string[] = []
    const result = parseOriginList('https://ok.example.com, not-a-url, ', (v) => invalid.push(v))
    expect(result).toEqual(['https://ok.example.com'])
    expect(invalid).toEqual(['not-a-url'])
  })

  it('drops entries without an http or https scheme', () => {
    const invalid: string[] = []
    expect(
      parseOriginList('localhost:3000, ftp://files.example.com', (v) => invalid.push(v))
    ).toEqual([])
    expect(invalid).toEqual(['localhost:3000', 'ftp://files.example.com'])
  })

  it('preserves non-default ports in the origin', () => {
    expect(parseOriginList('http://10.0.3.36:8080')).toEqual(['http://10.0.3.36:8080'])
  })
})
