import { describe, expect, it } from 'vitest'
import { deploymentSettingProblems } from '@/lib/core/config/deployment-settings-check'

const valid = {
  DATABASE_URL: 'postgresql://sim@db/sim',
  BETTER_AUTH_SECRET: 'b'.repeat(64),
  NEXT_PUBLIC_APP_URL: 'https://sim.example.com',
  ENCRYPTION_KEY: 'a'.repeat(64),
  INTERNAL_API_SECRET: 'c'.repeat(64),
  REDIS_URL: 'redis://redis:6379',
  API_ENCRYPTION_KEY: 'd'.repeat(64),
  CRON_SECRET: 'e'.repeat(64),
}

describe('deploymentSettingProblems', () => {
  it('accepts a complete, well-formed configuration', () => {
    expect(deploymentSettingProblems(valid)).toEqual([])
  })

  it('names an encryption key that is not 64 hex characters', () => {
    expect(
      deploymentSettingProblems({
        ...valid,
        ENCRYPTION_KEY: 'not-a-hex-key',
        API_ENCRYPTION_KEY: 'x',
      })
    ).toEqual([
      'ENCRYPTION_KEY must be 64 hex characters (openssl rand -hex 32)',
      'API_ENCRYPTION_KEY must be 64 hex characters (openssl rand -hex 32)',
    ])
  })

  it('names a secret shorter than 32 characters, and a missing required setting', () => {
    expect(
      deploymentSettingProblems({ ...valid, BETTER_AUTH_SECRET: 'short', INTERNAL_API_SECRET: '' })
    ).toEqual([
      'BETTER_AUTH_SECRET must be at least 32 characters (openssl rand -hex 32)',
      'INTERNAL_API_SECRET is required',
    ])
  })

  it('leaves URLs to the code that parses them, including a role-specific database URL', () => {
    expect(deploymentSettingProblems({ ...valid, DATABASE_URL: undefined })).toEqual([])
  })

  it('names an encryption key padded with whitespace, which the app rejects', () => {
    expect(deploymentSettingProblems({ ...valid, ENCRYPTION_KEY: `${'a'.repeat(64)}\n` })).toEqual([
      'ENCRYPTION_KEY must be 64 hex characters (openssl rand -hex 32)',
    ])
  })

  it('does not hold CRON_SECRET, which realtime never reads, to the 32-character minimum', () => {
    expect(deploymentSettingProblems({ ...valid, CRON_SECRET: 'short-but-working' })).toEqual([])
  })

  it('names a missing API_ENCRYPTION_KEY and CRON_SECRET', () => {
    expect(
      deploymentSettingProblems({ ...valid, API_ENCRYPTION_KEY: '', CRON_SECRET: undefined })
    ).toEqual(['API_ENCRYPTION_KEY is required', 'CRON_SECRET is required'])
  })
})
