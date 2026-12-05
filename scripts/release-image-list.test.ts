import { describe, expect, it } from 'vitest'
import { parseImageList, releaseRevision } from './release-image-list'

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

describe('parseImageList', () => {
  it('reads every reference the release pins, by kind', () => {
    expect(
      parseImageList(
        '{"function": "ghcr.io/simstudioai/sandbox-function:a", "agent": "ghcr.io/simstudioai/sandbox-agent:b"}',
        'v1.2.3'
      )
    ).toEqual({
      function: 'ghcr.io/simstudioai/sandbox-function:a',
      agent: 'ghcr.io/simstudioai/sandbox-agent:b',
    })
  })

  it.each([
    ['an empty map', '{}'],
    ['a non-string reference', '{"function": 1}'],
    ['an array', '["ghcr.io/simstudioai/sandbox-function:a"]'],
  ])('refuses %s rather than publishing a chart without the sandbox images', (_, json) => {
    expect(() => parseImageList(json, 'v1.2.3')).toThrow(/images.generated.json at v1.2.3/)
  })
})
