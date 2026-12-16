import { describe, expect, it } from 'vitest'
import { chipSelectOptionMatchesSearch } from './chip-select'

describe('chipSelectOptionMatchesSearch', () => {
  it('does not expose unrelated options through another option alias', () => {
    expect(
      chipSelectOptionMatchesSearch(
        { label: 'GitHub CLI', value: 'github', searchTerms: ['gh'] },
        'bq'
      )
    ).toBe(false)
  })
})
