import { describe, expect, it } from 'vitest'
import { iruNextCursor, iruUrl, normalizeIruDomain } from '@/tools/iru/utils'

describe('Iru API host', () => {
  it.each([
    ['https://Acme.api.kandji.io/api/v1/', 'acme.api.kandji.io'],
    ['acme.api.eu.kandji.io', 'acme.api.eu.kandji.io'],
    [' https://acme-it.api.iru.com ', 'acme-it.api.iru.com'],
  ])('stores %j as the bare tenant API host', (typed, host) => {
    expect(normalizeIruDomain(typed)).toBe(host)
  })

  it.each([
    'acme.kandji.io',
    'acme.api.kandji.io.attacker.com',
    'attacker.com/acme.api.kandji.io',
    'acme.api.kandji.io:8443',
    'user@acme.api.kandji.io',
    'http://acme.api.kandji.io',
    'acme.api.kandji.io/api/v2',
    'acme.api.eu.iru.com',
    '169.254.169.254',
    '',
  ])('refuses %j, which is not an Iru tenant API host', (typed) => {
    expect(() => normalizeIruDomain(typed)).toThrow('Enter your Iru API URL')
  })

  it('refuses a host outside Iru when building a request URL', () => {
    expect(() => iruUrl({ domain: 'internal.example.com' }, '/devices')).toThrow(
      'Enter your Iru API URL'
    )
  })
})

describe('Iru paging links', () => {
  it('passes back only the cursor, never the link host', () => {
    expect(
      iruNextCursor('https://accuhive.kandji.io/api/v1/users?cursor=cD0yOTE0Mw%3D%3D&limit=2')
    ).toBe('cD0yOTE0Mw==')
    expect(iruNextCursor(null)).toBeNull()
  })
})
