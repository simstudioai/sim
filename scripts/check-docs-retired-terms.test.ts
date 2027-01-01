import { describe, expect, it } from 'vitest'
import { findRetiredTerms } from './check-docs-retired-terms'

const terms = (mdx: string) => findRetiredTerms(mdx).map(({ text }) => text)

describe('docs retired terms', () => {
  it('flags the old run panel names, advanced mode, the vertical menu mark and canvas modes', () => {
    expect(
      terms(
        "Check the editor console.\nOpen the builder's terminal.\nSee the terminal output panel.\n" +
          'Switch the field to Advanced mode.\nSelect **⋮** on the row.\n' +
          'Left-drag in Hand mode.\nDrag in select mode.'
      )
    ).toEqual([
      'editor console',
      "builder's terminal",
      'terminal output panel',
      'Advanced mode',
      '**⋮**',
      'Hand mode',
      'select mode',
    ])
  })

  it('accepts the current names and unrelated uses of the words', () => {
    expect(
      terms(
        'Open the **Logs** panel.\nShow **Additional fields**.\nSelect **⋯**.\n' +
          'Left-drag in **Mover** mode.\nSelect the **Mode** field.\n' +
          'Run it in a terminal.\nThe console output is JSON.\nMCP server (advanced)'
      )
    ).toEqual([])
  })

  it('reads only the hand-written sections of a generated integration page', () => {
    const page =
      '| `fileData` | json | File, or text in advanced mode |\n' +
      '{/* MANUAL-CONTENT-START:usage */}\nSwitch a field to advanced mode.\n{/* MANUAL-CONTENT-END */}\n' +
      'Generated advanced mode text.'
    expect(
      findRetiredTerms(page, { manualContentOnly: true }).map(({ line, text }) => [line, text])
    ).toEqual([[3, 'advanced mode']])
  })
})
