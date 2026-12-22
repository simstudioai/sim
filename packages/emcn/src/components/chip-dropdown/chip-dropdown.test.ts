import { describe, expect, it } from 'vitest'
import { chipDropdownOptionMatchesSearch } from './chip-dropdown'

describe('chipDropdownOptionMatchesSearch', () => {
  it('does not expose unrelated options through another option alias', () => {
    expect(
      chipDropdownOptionMatchesSearch(
        { label: 'GitHub CLI', value: 'github', searchTerms: ['gh'] },
        'bq'
      )
    ).toBe(false)
  })
})
