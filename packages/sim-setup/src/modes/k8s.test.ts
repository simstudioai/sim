import { describe, expect, it } from 'vitest'
import { imageTagArgs } from './k8s'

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
