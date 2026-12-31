import { describe, expect, it } from 'vitest'
import { skippedStops } from './release'

describe('skippedStops', () => {
  it('names each stop strictly between the running and target releases', () => {
    expect(skippedStops('v0.9.79', 'v0.9.84')).toEqual(['v0.9.80', 'v0.9.82'])
    expect(skippedStops('v0.9.80', 'v0.9.84')).toEqual(['v0.9.82'])
    expect(skippedStops('v0.9.79', 'v0.9.82')).toEqual(['v0.9.80'])
    expect(skippedStops('v0.9.82', 'v1.0.0')).toEqual([])
  })

  it('compares numerically, not as text', () => {
    expect(skippedStops('v0.9.9', 'v0.9.81')).toEqual(['v0.9.80'])
  })

  it('cannot judge a tag that is not a release', () => {
    expect(skippedStops('latest', 'v0.9.84')).toEqual([])
  })
})
