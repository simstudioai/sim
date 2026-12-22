import { describe, expect, it } from 'vitest'
import {
  isSameSiteOrigin,
  normalizeOrigin,
  normalizeUsername,
} from '@/main/browser-credentials/origin'

describe('normalizeOrigin', () => {
  it.each([
    ['https://example.com/login?next=1', 'https://example.com'],
    ['https://EXAMPLE.com', 'https://example.com'],
    ['https://example.com:443/', 'https://example.com'],
    ['http://example.com:80/', 'http://example.com'],
    ['https://example.com:8443/', 'https://example.com:8443'],
  ])('reduces %s to %s', (input, expected) => {
    expect(normalizeOrigin(input)).toBe(expected)
  })

  it.each([
    ['file:///etc/passwd'],
    ['data:text/html,<h1>hi'],
    ['javascript:alert(1)'],
    ['about:blank'],
    ['android://token@com.example/'],
    ['not a url'],
    [''],
  ])('refuses %s, which cannot host a credential', (input) => {
    expect(normalizeOrigin(input)).toBeNull()
  })
})

describe('exact-origin identity', () => {
  it('reduces only identical sites to the same origin', () => {
    // Each of these is a different site as far as filling is concerned.
    // Widening any of them is how a password reaches somewhere it should not.
    expect(normalizeOrigin('https://example.com')).not.toBe(
      normalizeOrigin('https://sub.example.com')
    )
    expect(normalizeOrigin('https://accounts.google.com')).not.toBe(
      normalizeOrigin('https://google.com')
    )
    expect(normalizeOrigin('https://example.com')).not.toBe(normalizeOrigin('http://example.com'))
    expect(normalizeOrigin('https://example.com')).not.toBe(
      normalizeOrigin('https://example.com:8443')
    )
    expect(normalizeOrigin('https://example.com/a')).toBe(normalizeOrigin('https://EXAMPLE.com/b'))
  })
})

describe('normalizeUsername', () => {
  it('trims but preserves case', () => {
    expect(normalizeUsername('  Ada ')).toBe('Ada')
    expect(normalizeUsername('ada')).not.toBe(normalizeUsername('Ada'))
  })
})

describe('same-site credentials', () => {
  it.each([
    ['https://accounts.example.com', 'https://example.com'],
    ['https://www.example.co.uk', 'https://login.example.co.uk'],
  ])('offers a login from %s on %s', (credential, page) => {
    expect(isSameSiteOrigin(page, credential)).toBe(true)
  })

  it.each([
    ['the exact origin, which matches separately', 'https://example.com', 'https://example.com'],
    ['plain http', 'https://login.example.com', 'http://example.com'],
    ['an http credential', 'http://login.example.com', 'https://example.com'],
    ['a non-default port', 'https://login.example.com:8443', 'https://example.com'],
    ['another registrable domain', 'https://example.org', 'https://example.com'],
    ['a lookalike suffix', 'https://example.com.evil.test', 'https://example.com'],
    ['another tenant of a private suffix', 'https://alice.github.io', 'https://bob.github.io'],
    ['an unlisted suffix', 'https://a.dev.localhost', 'https://b.dev.localhost'],
    ['an internal name', 'https://a.intranet.corp', 'https://b.intranet.corp'],
    ['an IP address', 'https://10.0.0.1', 'https://10.0.0.2'],
    ['an unnormalized origin', 'https://LOGIN.example.com/', 'https://example.com'],
  ])('never widens to %s', (_case, credential, page) => {
    expect(isSameSiteOrigin(page, credential)).toBe(false)
  })
})
