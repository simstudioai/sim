import { describe, expect, it } from 'vitest'
import { normalizeOracleP6BaseUrl } from '@/lib/internal/oracle-p6/destination'

describe('normalizeOracleP6BaseUrl', () => {
  it.each([
    ['https://p6.example.com', 'https://p6.example.com/p6ws'],
    ['https://p6.example.com/', 'https://p6.example.com/p6ws'],
    [' https://P6.Example.com/p6ws/ ', 'https://p6.example.com/p6ws'],
    ['https://p6.example.com:8443/p6ws', 'https://p6.example.com:8443/p6ws'],
    ['https://p6.example.com/p6ws/restapi', 'https://p6.example.com/p6ws'],
    ['https://p6.example.com/p6ws/restapi/', 'https://p6.example.com/p6ws'],
    ['https://p6.example.com/custom-root', 'https://p6.example.com/custom-root'],
  ])('accepts %s as %s', (input, expected) => {
    expect(normalizeOracleP6BaseUrl(input)).toBe(expected)
  })

  it.each([
    '',
    'p6.example.com',
    'https:/p6.example.com/p6ws',
    'https:p6.example.com/p6ws',
    'http://p6.example.com/p6ws',
    'ftp://p6.example.com/p6ws',
    'https://user:secret@p6.example.com/p6ws',
    'https://user@p6.example.com/p6ws',
    'https://p6.example.com/p6ws?DatabaseName=other',
    'https://p6.example.com/p6ws#fragment',
    'https://p6.example.com/p6ws/../admin',
    'https://p6.example.com/p6ws/./restapi',
    'https://p6.example.com/%2e%2e/admin',
    'https://p6.example.com/p6ws\\restapi',
  ])('rejects %s', (input) => {
    expect(() => normalizeOracleP6BaseUrl(input)).toThrow()
  })
})
