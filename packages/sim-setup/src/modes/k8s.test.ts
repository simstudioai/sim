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
})
