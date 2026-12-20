import { describe, expect, it } from 'vitest'
import { imageTagArgs, releaseSecrets } from './k8s'

const DIGEST = 'sha256:0000000000000000000000000000000000000000000000000000000000000000'

describe('k8s image pins', () => {
  it('keeps a digest the existing release pins, without forcing latest or Always', () => {
    const args = imageTagArgs({ app: { image: { digest: DIGEST } } })

    expect(args).toContain(`app.image.digest=${DIGEST}`)
    expect(args).not.toContain('app.image.tag=latest')
    expect(args).not.toContain('app.image.pullPolicy=Always')
  })

  it('tracks latest, pulled on every start, for a component with no pin', () => {
    const args = imageTagArgs({ app: { image: { digest: DIGEST } } })

    expect(args).toContain('realtime.image.tag=latest')
    expect(args).toContain('realtime.image.pullPolicy=Always')
    expect(args).toContain('cron.image.tag=latest')
    expect(args).toContain('cron.image.pullPolicy=Always')
  })

  it('keeps unpinned realtime and migrations on the release the app is pinned to', () => {
    const args = imageTagArgs({ app: { image: { tag: 'v0.9.74' } } })

    expect(args).toContain('realtime.image.tag=v0.9.74')
    expect(args).toContain('migrations.image.tag=v0.9.74')
    expect(args).not.toContain('realtime.image.pullPolicy=Always')
  })

  it('passes tags as strings so a numeric-looking tag is not coerced', () => {
    const args = imageTagArgs({ app: { image: { tag: '20260101' } } })

    expect(args[args.indexOf('app.image.tag=20260101') - 1]).toBe('--set-string')
  })
})

describe('k8s secrets from an existing release', () => {
  const HEX = 'a'.repeat(64)
  const release = (env: Record<string, string>) => ({
    app: { env },
    postgresql: { auth: { password: 'db-password' } },
  })
  const required = {
    BETTER_AUTH_SECRET: 'b'.repeat(64),
    ENCRYPTION_KEY: HEX,
    INTERNAL_API_SECRET: 'i'.repeat(64),
  }

  it('keeps the encryption key of a release that predates CRON_SECRET', () => {
    const { secrets, reused } = releaseSecrets(release(required))

    expect(reused).toBe(true)
    expect(secrets).toMatchObject({ ...required, POSTGRES_PASSWORD: 'db-password' })
    expect(secrets.CRON_SECRET).toMatch(/^[0-9a-f]{64}$/)
    expect(secrets.API_ENCRYPTION_KEY).toMatch(/^[0-9a-f]{64}$/)
  })

  it.each(['ENCRYPTION_KEY', 'API_ENCRYPTION_KEY'])(
    'refuses to pass on a %s the chart would reject',
    (key) => {
      expect(() => releaseSecrets(release({ ...required, [key]: 'not-a-hex-key' }))).toThrow(
        `release's ${key} is not 64 hex characters`
      )
    }
  )
})
