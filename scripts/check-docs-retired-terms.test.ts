import { describe, expect, it } from 'vitest'
import { findRetiredTerms } from './check-docs-retired-terms'

const terms = (mdx: string) => findRetiredTerms(mdx).map(({ text }) => text)

describe('docs retired terms', () => {
  it('flags the old run panel names, advanced mode and the vertical menu mark', () => {
    expect(
      terms(
        "Check the editor console.\nOpen the builder's terminal.\nSee the terminal output panel.\n" +
          'Switch the field to Advanced mode.\nSelect **⋮** on the row.'
      )
    ).toEqual([
      'editor console',
      "builder's terminal",
      'terminal output panel',
      'Advanced mode',
      '**⋮**',
    ])
  })

  it('accepts the current names and unrelated uses of the words', () => {
    expect(
      terms(
        'Open the **Logs** panel.\nShow **Additional fields**.\nSelect **⋯**.\n' +
          'Run it in a terminal.\nThe console output is JSON.\nMCP server (advanced)'
      )
    ).toEqual([])
  })
})
