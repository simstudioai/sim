import { describe, expect, it } from 'vitest'
import { releaseRevision } from './write-chart-sandbox-images'

describe('releaseRevision', () => {
  it('reads the release tag when it exists', () => {
    expect(releaseRevision({ version: 'v1.2.3', tagPresent: true, headSubject: 'anything' })).toBe(
      'refs/tags/v1.2.3'
    )
  })

  it('reads HEAD on the untagged release commit', () => {
    expect(
      releaseRevision({ version: 'v1.2.3', tagPresent: false, headSubject: 'v1.2.3: release' })
    ).toBe('HEAD')
  })

  it.each([
    ['another release commit', 'v1.2.30: release'],
    ['an ordinary commit', 'fix(sandbox): v1.2.3: something'],
  ])('refuses %s when the tag is missing, naming the fetch failure', (_label, headSubject) => {
    expect(() =>
      releaseRevision({
        version: 'v1.2.3',
        tagPresent: false,
        headSubject,
        fetchError: "fatal: couldn't find remote ref\n",
      })
    ).toThrow(/not present and HEAD .* is not its release commit; fetching the tag failed: fatal/)
  })
})
