import { describe, expect, it } from 'vitest'
import { staleSelectionOptions } from '@/app/(product)/_lib/data/workflow-editor/selectors/stale-selections'

const loaded = new Set(['col_a', 'col_b'])

describe('staleSelectionOptions', () => {
  it('reports nothing while the list is not authoritative', () => {
    expect(
      staleSelectionOptions({ selected: ['col_gone'], optionIds: new Set(), listLoaded: false })
    ).toEqual([])
  })

  it('never treats a run-time expression, blank, or duplicate as stale', () => {
    expect(
      staleSelectionOptions({
        selected: ['<start.column>', '{{COLUMN}}', '', 'col_gone', 'col_gone'],
        optionIds: loaded,
        listLoaded: true,
      })
    ).toEqual([{ id: 'col_gone', label: 'col_gone' }])
  })
})
