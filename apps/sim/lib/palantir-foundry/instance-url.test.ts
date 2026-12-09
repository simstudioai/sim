import { describe, expect, it } from 'vitest'
import { normalizeFoundryUrl } from '@/lib/palantir-foundry/instance-url'

describe('normalizeFoundryUrl', () => {
  it.each([
    ['acme.palantirfoundry.com', 'https://acme.palantirfoundry.com'],
    [' https://Acme.palantirfoundry.com/workspace/home?tab=1 ', 'https://acme.palantirfoundry.com'],
    ['foundry.example.com:8443', 'https://foundry.example.com:8443'],
    ['https://foundry.example.com:8443/', 'https://foundry.example.com:8443'],
  ])('reduces %j to its origin', (input, expected) => {
    expect(normalizeFoundryUrl(input)).toBe(expected)
  })

  it.each([
    '',
    'http://acme.palantirfoundry.com',
    'ftp://acme.palantirfoundry.com',
    'https://acme.palantirfoundry.com@evil.example',
    'acme.palantirfoundry.com:secret@evil.example',
    'https:/acme.palantirfoundry.com',
    'https:acme.palantirfoundry.com',
  ])('refuses %j, which would send the client secret somewhere unsafe', (input) => {
    expect(() => normalizeFoundryUrl(input)).toThrow()
  })
})
